import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { assertContained, assertNotSymlink, UnsafePathError } from '../core/contain'
import { effectiveHooksDir } from '../core/attribution'
import { commonGitDir, gitToplevel } from '../core/git'
import { stopQuiet, writebackMode, writebackModeFor, type WritebackMode } from '../core/inline-block'
import { promptCaptureEnabled, setPromptCapture } from '../core/prompt-buffer'
import { readNoticesEnabled } from '../core/told'
import { mcpRegistration } from '../mcp/register'
import {
  AGENT_LABELS,
  AGENTS,
  type AgentId,
  agentsOnMachine,
  type MachineProbe,
  orderAgents,
  parseAgents,
  pickAgents,
  type PickerInput,
  type PickerOutput,
} from './agents'
import {
  CODEX_CONFIG,
  CODEX_DEFAULT_TOOLS,
  CODEX_DIRECT_KEY,
  CODEX_MCP_ADD,
  CODEX_TOOLS_APPROVAL,
  codexConfigRegistersSofar,
  codexDirectState,
  codexMcpState,
  codexMcpTable,
  codexUserConfigPath,
  withSofarDirect,
  withSofarServer,
  withSofarTable,
  parseCodexTools,
} from './codex-config'
import { TOOL_NAMES } from '@sofar/schema/tool-inputs'
import { payloadV034 } from '../core/host-payload'
import { detectFormatterHazards, hostShapedJSON } from './formatters'
import type { HookName } from './host'
import { detectTailwindV4, SOURCE_NOT_SINCE } from './scanners'
import { fail, ok, REPO_MD_STUB, type CmdResult } from './shared'
import {
  appendWiringEntry,
  type Consent,
  consentedWired,
  journalPath,
  readConsent,
  sha256Hex,
  type WiringFile,
  type WiringSelection,
} from './wiring-journal'
import type { StateEnv } from '../core/state-dir'
import { version as SOFAR_VERSION } from '../../package.json'
import { type Caps, createStyle, stderrCaps, stdoutCaps, symbolsFor } from './ui'
import sessionStartShim from '../hooks/session-start.sh'
import userPromptSubmitShim from '../hooks/user-prompt-submit.sh'
import postToolUseShim from '../hooks/post-tool-use.sh'
import postToolUseFailureShim from '../hooks/post-tool-use-failure.sh'
import preToolUseShim from '../hooks/pre-tool-use.sh'
import stopShim from '../hooks/stop.sh'
import sessionEndShim from '../hooks/session-end.sh'
import driveAwaitShim from '../hooks/drive-await.sh'
import postToolBatchShim from '../hooks/post-tool-batch.sh'
import { AWAIT_HOOK_TIMEOUT_SEC } from '../core/run-await'
import prepareCommitMsgShim from '../hooks/prepare-commit-msg.sh'
import preCommitShim from '../hooks/pre-commit.sh'
import { PAGED_CLAUSES, PAGED_POINTER } from '../core/paged-clauses'
import { activeContextLine } from './config'

/** Identifies a prepare-commit-msg hook as sofar's, so ours can be kept current
 * while a hand-written one is left strictly alone. */
export const GIT_HOOK_MARKER = 'sofar prepare-commit-msg shim'
/** Identifies a pre-commit hook as sofar's (memory-lead 2.3, D9). */
export const PRE_COMMIT_MARKER = 'sofar pre-commit shim'

/** One git hook sofar installs, and what a user who keeps their own must add by hand. */
interface GitHookSpec {
  name: string
  shim: string
  marker: string
  /** The line that does sofar's part, for a hook we may not write. */
  line: string
  /** What is missing while it is not installed. */
  purpose: string
}

/** The git hooks `sofar init` installs, never clobbering (D5; memory-lead D9 added pre-commit). */
export const GIT_HOOKS: readonly GitHookSpec[] = [
  { name: 'prepare-commit-msg', shim: prepareCommitMsgShim, marker: GIT_HOOK_MARKER, line: '`sofar commit-trailer "$1"`', purpose: 'attribution' },
  {
    name: 'pre-commit',
    shim: preCommitShim,
    marker: PRE_COMMIT_MARKER,
    line: '`sofar check --staged` (it exits 10 only to refuse a commit)',
    purpose: 'decision checks at commit',
  },
]

/**
 * `sofar init` (task 4.1, SPEC §CLI) — make a repo sofar-ready:
 *   .sofar/ (repo.md stub + bindings.json), hook shims in .claude/hooks/,
 *   .claude/settings.json hooks block, .mcp.json registration, and the
 *   total-jurisdiction protocol blocks (BD19) in CLAUDE.md (MCP loop) and
 *   AGENTS.md (CLI convention dialect for MCP-less tools — task 5.1, BD31).
 *
 * Idempotency is BYTE-LEVEL: a file is written only when its target content
 * differs, so a second run changes nothing (SPEC §Acceptance criteria, Phase 4).
 * Hand-written files are sacred: repo.md is never overwritten; CLAUDE.md
 * outside (and inside) the markers is never touched once the block exists;
 * settings.json/.mcp.json are merged, never clobbered — unparseable JSON in
 * either aborts with exit 1 rather than risking user config. Both are written
 * in the shape the host's own formatter would print (r1-fixes 1.4, D7:
 * biome.json(c) > Prettier config > .editorconfig, short arrays on one
 * line; the plain 2-space form when none is configured), so a Biome or
 * Prettier pass over the repo leaves them byte-identical instead of churning
 * them into the agent's next commit.
 *
 * Shim TEXT ships inside the bundle (esbuild `loader: {'.sh': 'text'}`) —
 * only dist/ is published, so init never reads src/hooks/ at runtime.
 */

export const PROTOCOL_START = '<!-- sofar:protocol -->'
export const PROTOCOL_END = '<!-- /sofar:protocol -->'

/**
 * Every CLAUDE.md protocol block sofar has ever SHIPPED, current one excluded
 * (speed-2 T6).
 *
 * The block is sofar's only lever on agent behaviour, and init used to never
 * touch it once installed — so no protocol change could reach a repo that had
 * already run init, and the product could not evolve its own core mechanism in
 * the field. Refreshing blindly is the opposite failure: a block the user has
 * edited is theirs, and this very repo's carries a local ORDER MATTERS clause.
 *
 * A byte-match against this ledger proves a previous sofar wrote the block and
 * nobody has touched it since, which is exactly when replacing it is safe.
 * Anything else is customized and is reported, never rewritten.
 *
 * APPEND, never edit: every entry must stay byte-exact forever, or the repos
 * still carrying it stop matching and silently fall back to "customized". When
 * changing PROTOCOL_BLOCK, move the OLD text here first.
 */
export const PROTOCOL_BLOCK_V1 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, or ad-hoc notes. If it is worth keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: orient from the record — call \`sofar_get_state\` (MCP) or run
  \`sofar status\`. Do not ask for context the record already answers.
  Then call \`sofar_start_session\` passing the \`session_id\` from the
  injected context line ("Session: <id> — …") so your events attach to
  YOUR session — never omit it when that line is present (omitting mints
  a separate session id and orphans the hook-registered one).
- DURING: log decisions (\`sofar_log_decision\`) and task status changes
  (\`sofar_update_task\`) as they happen.
- BEFORE FINISHING: write back with \`sofar_end_session\` (summary +
  next action). The Stop hook blocks sessions that skip this.
${PROTOCOL_END}
`

/**
 * Superseded by the repo-memory-capture D1 refresh, which added the
 * `sofar_remember` clause to DURING. Kept byte-exact — see the ledger note.
 */
export const PROTOCOL_BLOCK_V2 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, or ad-hoc notes. If it is worth keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches. Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative.
  Do still call \`sofar_start_session\`, passing the \`session_id\` from the
  injected context line ("Session: <id> — …"). It is not bookkeeping: it
  pins which record your writes land in — without it they follow the
  branch binding, which moves mid-session — and attaches them to YOUR
  session rather than minting a separate id that orphans the
  hook-registered one.
- DURING: log decisions (\`sofar_log_decision\`) and task status changes
  (\`sofar_update_task\`) as they happen.
- BEFORE FINISHING: write back with \`sofar_end_session\` (summary +
  next action). The Stop hook blocks sessions that skip this.
${PROTOCOL_END}
`

/**
 * Superseded by peer-messaging 3.1, which named a message from another
 * session as a channel work state can arrive through. Kept byte-exact — see
 * the ledger note.
 */
export const PROTOCOL_BLOCK_V3 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, or ad-hoc notes. If it is worth keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches. Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative.
  Do still call \`sofar_start_session\`, passing the \`session_id\` from the
  injected context line ("Session: <id> — …"). It is not bookkeeping: it
  pins which record your writes land in — without it they follow the
  branch binding, which moves mid-session — and attaches them to YOUR
  session rather than minting a separate id that orphans the
  hook-registered one.
- DURING: log decisions (\`sofar_log_decision\`) and task status changes
  (\`sofar_update_task\`) as they happen. An operational fact you learn is
  NOT a decision — a release command, a failure mode and how it is
  diagnosed, a convention every later session needs. Promote it with
  \`sofar_remember\` the moment you learn it, or it lives only in your own
  context and dies with the session.
- BEFORE FINISHING: write back with \`sofar_end_session\` (summary +
  next action). The Stop hook blocks sessions that skip this.
${PROTOCOL_END}
`

/**
 * Superseded by session-orientation 1.1, which added the re-homing clause.
 * Kept byte-exact — see the ledger note.
 */
export const PROTOCOL_BLOCK_V4 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches. Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative.
  Do still call \`sofar_start_session\`, passing the \`session_id\` from the
  injected context line ("Session: <id> — …"). It is not bookkeeping: it
  pins which record your writes land in — without it they follow the
  branch binding, which moves mid-session — and attaches them to YOUR
  session rather than minting a separate id that orphans the
  hook-registered one.
- DURING: log decisions (\`sofar_log_decision\`) and task status changes
  (\`sofar_update_task\`) as they happen. An operational fact you learn is
  NOT a decision — a release command, a failure mode and how it is
  diagnosed, a convention every later session needs. Promote it with
  \`sofar_remember\` the moment you learn it, or it lives only in your own
  context and dies with the session.
- BEFORE FINISHING: write back with \`sofar_end_session\` (summary +
  next action). The Stop hook blocks sessions that skip this.
${PROTOCOL_END}
`

/**
 * Superseded by in-session-drive 2.4, which added the DRIVING clause.
 * Kept byte-exact — see the ledger note.
 */
export const PROTOCOL_BLOCK_V5 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches. Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative.
  Do still call \`sofar_start_session\`, passing the \`session_id\` from the
  injected context line ("Session: <id> — …"). It is not bookkeeping: it
  pins which record your writes land in — without it they follow the
  branch binding, which moves mid-session — and attaches them to YOUR
  session rather than minting a separate id that orphans the
  hook-registered one.
- RE-HOME the moment the work turns out to belong to a DIFFERENT record
  than the one injected: call \`sofar_start_session\` again with that
  \`initiative\` (plus the same \`session_id\`). Passing \`initiative\` to any
  other tool routes ONE write; re-homing moves the SESSION. That
  distinction is the whole point — \`sofar_end_session\` takes no
  \`initiative\` and always follows the home, so a session that only ever
  targets writes one at a time still files its write-back, the event the
  next session reads first, in the wrong record.
- DURING: log decisions (\`sofar_log_decision\`) and task status changes
  (\`sofar_update_task\`) as they happen. An operational fact you learn is
  NOT a decision — a release command, a failure mode and how it is
  diagnosed, a convention every later session needs. Promote it with
  \`sofar_remember\` the moment you learn it, or it lives only in your own
  context and dies with the session.
- BEFORE FINISHING: write back with \`sofar_end_session\` (summary +
  next action). The Stop hook blocks sessions that skip this.
${PROTOCOL_END}
`

/**
 * The block before r1-fixes 2.1 (D10): every task change went through
 * sofar_update_task and the write-back carried none; the START line did not
 * yet name the next D/M ids the digest now ends with.
 */
export const PROTOCOL_BLOCK_V6 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches. Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative.
  Do still call \`sofar_start_session\`, passing the \`session_id\` from the
  injected context line ("Session: <id> — …"). It is not bookkeeping: it
  pins which record your writes land in — without it they follow the
  branch binding, which moves mid-session — and attaches them to YOUR
  session rather than minting a separate id that orphans the
  hook-registered one.
- RE-HOME the moment the work turns out to belong to a DIFFERENT record
  than the one injected: call \`sofar_start_session\` again with that
  \`initiative\` (plus the same \`session_id\`). Passing \`initiative\` to any
  other tool routes ONE write; re-homing moves the SESSION. That
  distinction is the whole point — \`sofar_end_session\` takes no
  \`initiative\` and always follows the home, so a session that only ever
  targets writes one at a time still files its write-back, the event the
  next session reads first, in the wrong record.
- DURING: log decisions (\`sofar_log_decision\`) and task status changes
  (\`sofar_update_task\`) as they happen. An operational fact you learn is
  NOT a decision — a release command, a failure mode and how it is
  diagnosed, a convention every later session needs. Promote it with
  \`sofar_remember\` the moment you learn it, or it lives only in your own
  context and dies with the session.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST with \`sofar_end_session\`
  — the run's first session resumes from your next action — then start it
  with \`sofar drive <slug> --detach\`, adding \`--allow\` for what proving
  a task needs (the test command) and \`--session-timeout\`. Relay what it
  prints: the run id, every warning, how to stop it. Do not write to that
  record again while the run goes. \`sofar drive <slug> --stop\` ends it.
- BEFORE FINISHING: write back with \`sofar_end_session\` (summary +
  next action). The Stop hook blocks sessions that skip this.
${PROTOCOL_END}
`

/**
 * The BD19 total-jurisdiction protocol block. Clauses (a)–(c) are contract
 * (SPEC §CLI): record-only state, \`sofar new\` before unmatched work,
 * bindings resolve the record — plus the read-orient/write-back loop.
 *
 * Clause 1 names messages from other sessions (peer-messaging 3.1). Claude
 * Code sessions can message each other, and such a message is text between
 * two live sessions — "never conversation history or files" — that collapses
 * to a one-line row and dies with the session that heard it. Transport, never
 * storage: a finding that arrives that way is work state entering through a
 * channel the record cannot see, which is the first genuine hole in total
 * jurisdiction. Naming the channel is the whole fix, because the clause's
 * existing instruction already says what to do about it.
 *
 * START names RE-HOMING (session-orientation 1.1). The mechanism has always
 * been there — an explicit \`initiative\` on \`sofar_start_session\` beats the
 * branch (start-session.ts) and every surface follows the session's home
 * (resolveSessionFirst) — but nothing TOLD an agent to use it, so an agent
 * whose work moved to another record adopted the branch's initiative and
 * stayed mis-homed for its whole life. Not a cosmetic miss: \`sofar_end_session\`
 * is the ONE write tool that takes no \`initiative\`, so a mis-homed session
 * can route every decision correctly by hand and still file its write-back —
 * the event the next session reads first — in the wrong record.
 *
 * The rule of thumb is the load-bearing half: an \`initiative\` arg routes ONE
 * write, re-homing moves the SESSION. Without it the natural reading is that
 * per-call targeting is sufficient, which is exactly the failure.
 *
 * DRIVING (in-session-drive 2.4, D1) is how an operator's "run this in sofar
 * drive" becomes a run: every agent has a shell, none outlives an unattended
 * run, so the clause names --detach. The write-back comes FIRST because a
 * write-back filed after the run starts becomes the next action a driven
 * session resumes from; --detach refuses the other order when it can see it.
 */
/**
 * V7 (r1-fixes 2.1/2.6/in-session-drive 2.4 era): the block before r1-fixes 2.5
 * added the "a note or summary is WHY" clause to DURING (D24).
 * Kept byte-exact — see the ledger note.
 */
const PROTOCOL_BLOCK_V7 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches, and the
  next D/M ids (cite the decision you are about to log by that id). Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative.
  Do still call \`sofar_start_session\`, passing the \`session_id\` from the
  injected context line ("Session: <id> — …"). It is not bookkeeping: it
  pins which record your writes land in — without it they follow the
  branch binding, which moves mid-session — and attaches them to YOUR
  session rather than minting a separate id that orphans the
  hook-registered one.
- RE-HOME the moment the work turns out to belong to a DIFFERENT record
  than the one injected: call \`sofar_start_session\` again with that
  \`initiative\` (plus the same \`session_id\`). Passing \`initiative\` to any
  other tool routes ONE write; re-homing moves the SESSION. That
  distinction is the whole point — \`sofar_end_session\` takes no
  \`initiative\` and always follows the home, so a session that only ever
  targets writes one at a time still files its write-back, the event the
  next session reads first, in the wrong record.
- DURING: log decisions (\`sofar_log_decision\`) as they happen, and task
  status changes with \`sofar_update_task\` — or, when several land together
  at wrap-up, in \`sofar_end_session\`'s \`tasks\`. An operational fact you learn is
  NOT a decision — a release command, a failure mode and how it is
  diagnosed, a convention every later session needs. Promote it with
  \`sofar_remember\` the moment you learn it, or it lives only in your own
  context and dies with the session.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST with \`sofar_end_session\`
  — the run's first session resumes from your next action — then start it
  with \`sofar drive <slug> --detach\`, adding \`--allow\` for what proving
  a task needs (the test command) and \`--session-timeout\`. Relay what it
  prints: the run id, every warning, how to stop it. Do not write to that
  record again while the run goes. \`sofar drive <slug> --stop\` ends it.
- BEFORE FINISHING: write back with \`sofar_end_session\` (summary +
  next action, plus any task status changes not yet logged, in \`tasks\`).
  The Stop hook blocks sessions that skip this.
${PROTOCOL_END}
`

/**
 * V8 (r1-fixes 2.5 era): the block before memory-lead 1.1 (D3) — START
 * required sofar_start_session and DURING logged decisions, task changes and
 * memories one call at a time. Kept byte-exact — see the ledger note.
 */
export const PROTOCOL_BLOCK_V8 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches, and the
  next D/M ids (cite the decision you are about to log by that id). Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative.
  Do still call \`sofar_start_session\`, passing the \`session_id\` from the
  injected context line ("Session: <id> — …"). It is not bookkeeping: it
  pins which record your writes land in — without it they follow the
  branch binding, which moves mid-session — and attaches them to YOUR
  session rather than minting a separate id that orphans the
  hook-registered one.
- RE-HOME the moment the work turns out to belong to a DIFFERENT record
  than the one injected: call \`sofar_start_session\` again with that
  \`initiative\` (plus the same \`session_id\`). Passing \`initiative\` to any
  other tool routes ONE write; re-homing moves the SESSION. That
  distinction is the whole point — \`sofar_end_session\` takes no
  \`initiative\` and always follows the home, so a session that only ever
  targets writes one at a time still files its write-back, the event the
  next session reads first, in the wrong record.
- DURING: log decisions (\`sofar_log_decision\`) as they happen, and task
  status changes with \`sofar_update_task\` — or, when several land together
  at wrap-up, in \`sofar_end_session\`'s \`tasks\`. A note or summary is WHY:
  files, commands, test outcomes and commits are captured by hooks and
  derived, never restated. An operational fact you learn is
  NOT a decision — a release command, a failure mode and how it is
  diagnosed, a convention every later session needs. Promote it with
  \`sofar_remember\` the moment you learn it, or it lives only in your own
  context and dies with the session.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST with \`sofar_end_session\`
  — the run's first session resumes from your next action — then start it
  with \`sofar drive <slug> --detach\`, adding \`--allow\` for what proving
  a task needs (the test command) and \`--session-timeout\`. Relay what it
  prints: the run id, every warning, how to stop it. Do not write to that
  record again while the run goes. \`sofar drive <slug> --stop\` ends it.
- BEFORE FINISHING: write back with \`sofar_end_session\` (summary +
  next action, plus any task status changes not yet logged, in \`tasks\`).
  The Stop hook blocks sessions that skip this.
${PROTOCOL_END}
`


/**
 * V9 (memory-lead 1.1, D3; shipped in 0.33.0-rc.2): the block before
 * drive-visibility 3.6. Its DRIVING clause said nothing of keep-awake or of
 * watching the run with --await. Kept byte-exact — see the ledger note.
 */
export const PROTOCOL_BLOCK_V9 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches, and the
  next D/M ids (cite the decision you are about to log by that id). Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative. The files under \`.sofar/\` are
  projections of the same record: open one only for full text the block
  points to.
  On Claude Code, sofar's tools adopt this session from its own id: there is
  no start call. Elsewhere, call \`sofar_start_session\` first with the
  \`session_id\` from the injected "Session:" line — it pins which record
  your writes land in and attaches them to YOUR session.
- RE-HOME the moment the work turns out to belong to a DIFFERENT record
  than the one injected: call \`sofar_start_session\` with that
  \`initiative\` (plus the \`session_id\` from the "Session:" line).
  Passing \`initiative\` to any other tool routes ONE write; re-homing moves the SESSION,
  because \`sofar_end_session\` takes no \`initiative\` and always follows the home.
- DURING: work; the record is written once, at wrap-up. Keep track of what
  the session decides and changes — \`sofar_end_session\` carries all of it.
  Call \`sofar_log_decision\` mid-session only for a decision a concurrent
  session must see before you finish. A rule is worded as the operator
  worded it, with their exact words in \`quote\`. A note or summary is WHY:
  files, commands, test outcomes and commits are captured by hooks and
  derived, never restated.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST with \`sofar_end_session\`
  — the run's first session resumes from your next action — then start it
  with \`sofar drive <slug> --detach\`, adding \`--allow\` for what proving
  a task needs (the test command) and \`--session-timeout\`. Relay what it
  prints: the run id, every warning, how to stop it. Do not write to that
  record again while the run goes. \`sofar drive <slug> --stop\` ends it.
- BEFORE FINISHING: write back with ONE \`sofar_end_session\` call —
  summary and next action, plus the session's \`decisions\` (each as
  sofar_log_decision's arguments), \`tasks\` (status changes; a task the
  plan lacks, with its \`title\`), \`phases\`, \`memories\` (operational
  facts every later session needs: a release command, a failure mode and
  its diagnosis, a convention) and \`notes\`. The Stop hook blocks sessions
  that skip this.
${PROTOCOL_END}
`

/**
 * V10 (drive-visibility 3.6; shipped in 0.34.0-rc.1): the block before the
 * rewake-hook ruling. Its DRIVING clause told a Claude Code agent to watch
 * the run with a background --await, which the rewake hook already does.
 * Kept byte-exact — see the ledger note.
 */
export const PROTOCOL_BLOCK_V10 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches, and the
  next D/M ids (cite the decision you are about to log by that id). Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative. The files under \`.sofar/\` are
  projections of the same record: open one only for full text the block
  points to.
  On Claude Code, sofar's tools adopt this session from its own id: there is
  no start call. Elsewhere, call \`sofar_start_session\` first with the
  \`session_id\` from the injected "Session:" line — it pins which record
  your writes land in and attaches them to YOUR session.
- RE-HOME the moment the work turns out to belong to a DIFFERENT record
  than the one injected: call \`sofar_start_session\` with that
  \`initiative\` (plus the \`session_id\` from the "Session:" line).
  Passing \`initiative\` to any other tool routes ONE write; re-homing moves the SESSION,
  because \`sofar_end_session\` takes no \`initiative\` and always follows the home.
- DURING: work; the record is written once, at wrap-up. Keep track of what
  the session decides and changes — \`sofar_end_session\` carries all of it.
  Call \`sofar_log_decision\` mid-session only for a decision a concurrent
  session must see before you finish. A rule is worded as the operator
  worded it, with their exact words in \`quote\`. A note or summary is WHY:
  files, commands, test outcomes and commits are captured by hooks and
  derived, never restated.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST with \`sofar_end_session\`
  — the run's first session resumes from your next action — then start it
  with \`sofar drive <slug> --detach\`, adding \`--allow\` for what proving
  a task needs (the test command) and \`--session-timeout\`. Relay what it
  prints: the run id, every warning, how to stop it. When it says
  keep-awake is unset, ask the operator and save the answer with
  \`sofar drive --keep-awake-setting on|off\`. Then run
  \`sofar drive <slug> --await\` in a background shell: silent until the
  run stops or its driver dies, it prints ONE line and exits — relay it (a
  needs_user stop carries the operator's question). Do not write to that
  record again while the run goes. \`sofar drive <slug> --stop\` ends it.
- BEFORE FINISHING: write back with ONE \`sofar_end_session\` call —
  summary and next action, plus the session's \`decisions\` (each as
  sofar_log_decision's arguments), \`tasks\` (status changes; a task the
  plan lacks, with its \`title\`), \`phases\`, \`memories\` (operational
  facts every later session needs: a release command, a failure mode and
  its diagnosis, a convention) and \`notes\`. The Stop hook blocks sessions
  that skip this.
${PROTOCOL_END}
`

export const PROTOCOL_BLOCK_V11 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches, and the
  next D/M ids (cite the decision you are about to log by that id). Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative. The files under \`.sofar/\` are
  projections of the same record: open one only for full text the block
  points to.
  On Claude Code, sofar's tools adopt this session from its own id: there is
  no start call. Elsewhere, call \`sofar_start_session\` first with the
  \`session_id\` from the injected "Session:" line — it pins which record
  your writes land in and attaches them to YOUR session.
- RE-HOME the moment the work turns out to belong to a DIFFERENT record
  than the one injected: call \`sofar_start_session\` with that
  \`initiative\` (plus the \`session_id\` from the "Session:" line).
  Passing \`initiative\` to any other tool routes ONE write; re-homing moves the SESSION,
  because \`sofar_end_session\` takes no \`initiative\` and always follows the home.
- DURING: work; the record is written once, at wrap-up. Keep track of what
  the session decides and changes — \`sofar_end_session\` carries all of it.
  Call \`sofar_log_decision\` mid-session only for a decision a concurrent
  session must see before you finish. A rule is worded as the operator
  worded it, with their exact words in \`quote\`. A note or summary is WHY:
  files, commands, test outcomes and commits are captured by hooks and
  derived, never restated.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST with \`sofar_end_session\`
  — the run's first session resumes from your next action — then start it
  with \`sofar drive <slug> --detach\`, adding \`--allow\` for what proving
  a task needs (the test command) and \`--session-timeout\`. Relay what it
  prints: the run id, every warning, how to stop it. When it says
  keep-awake is unset, ask the operator and save the answer with
  \`sofar drive --keep-awake-setting on|off\`. Do not start a watcher:
  sofar's rewake hook watches the run you detached and, when it stops or
  its driver dies, wakes this session with ONE line — relay it (a
  needs_user stop carries the operator's question). Only when
  \`.claude/hooks/drive-await.sh\` is absent, run
  \`sofar drive <slug> --await\` in a background shell instead; it prints
  that same line and exits. Do not write to that record again while the
  run goes. \`sofar drive <slug> --stop\` ends it.
- BEFORE FINISHING: write back with ONE \`sofar_end_session\` call —
  summary and next action, plus the session's \`decisions\` (each as
  sofar_log_decision's arguments), \`tasks\` (status changes; a task the
  plan lacks, with its \`title\`), \`phases\`, \`memories\` (operational
  facts every later session needs: a release command, a failure mode and
  its diagnosis, a convention) and \`notes\`. The Stop hook blocks sessions
  that skip this.
${PROTOCOL_END}
`

/**
 * r1-fixes 4.6 (L36): PLAN — the operator's roadmap or spec goes in the plan's
 * brief verbatim before it is decomposed. Everything else is V11.
 */
export const PROTOCOL_BLOCK_V12 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches, and the
  next D/M ids (cite the decision you are about to log by that id). Do not
  call \`sofar_get_state\` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative. The files under \`.sofar/\` are
  projections of the same record: open one only for full text the block
  points to.
  On Claude Code, sofar's tools adopt this session from its own id: there is
  no start call. Elsewhere, call \`sofar_start_session\` first with the
  \`session_id\` from the injected "Session:" line — it pins which record
  your writes land in and attaches them to YOUR session.
- RE-HOME the moment the work turns out to belong to a DIFFERENT record
  than the one injected: call \`sofar_start_session\` with that
  \`initiative\` (plus the \`session_id\` from the "Session:" line).
  Passing \`initiative\` to any other tool routes ONE write; re-homing moves the SESSION,
  because \`sofar_end_session\` takes no \`initiative\` and always follows the home.
- PLAN: when the operator hands you a roadmap, a spec or a list of steps,
  put their words in the plan's \`brief\` VERBATIM (\`sofar_update_plan\`)
  before you decompose them into phases and tasks. Tasks are your summary
  and lose words; the brief is what "the next item on the roadmap" means in
  a later session, and a finished task list does not finish the brief. A
  replace that omits \`brief\` keeps the last one.
- DURING: work; the record is written once, at wrap-up. Keep track of what
  the session decides and changes — \`sofar_end_session\` carries all of it.
  Call \`sofar_log_decision\` mid-session only for a decision a concurrent
  session must see before you finish. A rule is worded as the operator
  worded it, with their exact words in \`quote\`. A note or summary is WHY:
  files, commands, test outcomes and commits are captured by hooks and
  derived, never restated.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST with \`sofar_end_session\`
  — the run's first session resumes from your next action — then start it
  with \`sofar drive <slug> --detach\`, adding \`--allow\` for what proving
  a task needs (the test command) and \`--session-timeout\`. Relay what it
  prints: the run id, every warning, how to stop it. When it says
  keep-awake is unset, ask the operator and save the answer with
  \`sofar drive --keep-awake-setting on|off\`. Do not start a watcher:
  sofar's rewake hook watches the run you detached and, when it stops or
  its driver dies, wakes this session with ONE line — relay it (a
  needs_user stop carries the operator's question). Only when
  \`.claude/hooks/drive-await.sh\` is absent, run
  \`sofar drive <slug> --await\` in a background shell instead; it prints
  that same line and exits. Do not write to that record again while the
  run goes. \`sofar drive <slug> --stop\` ends it.
- BEFORE FINISHING: write back with ONE \`sofar_end_session\` call —
  summary and next action, plus the session's \`decisions\` (each as
  sofar_log_decision's arguments), \`tasks\` (status changes; a task the
  plan lacks, with its \`title\`), \`phases\`, \`memories\` (operational
  facts every later session needs: a release command, a failure mode and
  its diagnosis, a convention) and \`notes\`. The Stop hook blocks sessions
  that skip this.
${PROTOCOL_END}
`

/**
 * r3-fixes 2.9 (D6): the PLAN wording each block shipped with, and what
 * replaced it — the brief grows by reference (a kept prompt id, or the words
 * appended), never by retyping or resending it. Exported so the ledger tests
 * can strip exactly this edit and find the shipped block underneath.
 */
export const BRIEF_BY_REFERENCE = {
  claude: [`  before you decompose them into phases and tasks. Tasks are your summary
  and lose words; the brief is what "the next item on the roadmap" means in
  a later session, and a finished task list does not finish the brief. A
  replace that omits \`brief\` keeps the last one.`,
  `  before you decompose them into phases and tasks. Tasks are your summary
  and lose words; the brief is what "the next item on the roadmap" means in
  a later session, and a finished task list does not finish the brief. A
  replace that omits \`brief\` keeps the last one. Never retype or resend
  it to add to it: sofar keeps a session's prompts as P1, P2, … (the prompt
  hook names a long one), so keep the operator's by id —
  \`sofar_end_session\` \`brief_append: ["P1"]\` — and sofar copies it
  verbatim; words with no id go in \`brief_append\` as they are.`],
  agents: [`  a later session, and a finished task list does not finish the brief. A
  replace that omits "brief" keeps the last one. plan_updated is
  a FULL replace — resend every phase and task, with statuses, each time:
  \`sofar event append <slug> --source <tool> --type plan_updated --payload '{"plan":{"goal":"<goal>","brief":"<roadmap or spec, verbatim>","phases":`,
  `  a later session, and a finished task list does not finish the brief.
  Never retype or resend it to add to it: sofar keeps a session's prompts
  as P1, P2, … (sofar's prompt hook names a long one), so keep the
  operator's by id and sofar copies it verbatim —
  \`sofar event append <slug> --source <tool> --type brief_appended --payload '{"prompt":"P1"}'\`
  — and put words with no id in as \`{"text":"<their words, verbatim>"}\`
  (with MCP tools, \`brief_append\` on the write-back). A
  plan_updated that omits "brief" keeps it. plan_updated is
  a FULL replace — resend every phase and task, with statuses, each time:
  \`sofar event append <slug> --source <tool> --type plan_updated --payload '{"plan":{"goal":"<goal>","phases":`],
} as const satisfies Record<'claude' | 'agents', readonly [string, string]>

/**
 * r3-fixes 2.5 (D15): the link disposition — a rule names what it replaces,
 * or says "none", or sofar asks. As BRIEF_BY_REFERENCE: what each block
 * shipped with and what replaced it, exported for the ledger tests.
 */
export const LINK_DISPOSITION = {
  claude: [
    `  worded it, with their exact words in \`quote\`. A note or summary is WHY:`,
    `  worded it, with their exact words in \`quote\`. A rule that replaces an
  earlier one names it in \`supersedes\` ("D<n>"); one that replaces nothing
  says \`"supersedes":"none"\`, or sofar asks you to answer with
  \`sofar supersedes D<n> <D<m>|none>\`. A note or summary is WHY:`,
  ],
  agents: [
    `  as \`sofar status\` shows it), and a "rule" when the old one had a rule.
`,
    `  as \`sofar status\` shows it), and a "rule" when the old one had a rule.
  A new rule that replaces nothing says "supersedes":"none"; a rule that
  says neither is filed with its link pending, and sofar asks you to answer
  with \`sofar supersedes D<n> <D<m>|none>\`.
`,
  ],
} as const satisfies Record<'claude' | 'agents', readonly [string, string]>

/**
 * linked-context 5.4: LINKS — name another record as `<slug> <id>`, and
 * declare waits_on when blocked on it; r3-fixes 2.9: BRIEF_BY_REFERENCE;
 * r3-fixes 2.5: LINK_DISPOSITION. Everything else is V12, which stays a byte-exact literal; this block
 * inserts the bullet before DURING.
 */
export const PROTOCOL_BLOCK_V13 = PROTOCOL_BLOCK_V12.replace(...BRIEF_BY_REFERENCE.claude).replace(...LINK_DISPOSITION.claude).replace(
  '- DURING: work; the record is written once',
  `- LINKS: name another record's task, decision or memory as \`<slug> <id>\`
  (\`billing 2.3\`, \`billing D4\`, \`billing M2\`) — a bare id means this
  record's. When a task cannot finish until something in another record
  moves, mark it blocked AND declare it: \`waits_on: ["<slug> <id>"]\` (or
  the whole \`<slug>\`) on the task change. A cite is only offered as worth
  reading; a declared wait is what the Travel block reports as moved or
  resolved.
- DURING: work; the record is written once`,
)

/**
 * r4-fixes D61: V13 plus the one mid-session write a tool-mode session makes —
 * delegated work marked done as it lands, so a lead waiting on background
 * agents or a workflow does not read 0/N on the record (and the statusline)
 * until it wraps up. V13 stays byte-exact in the ledger; the inline block
 * still derives from V13, since its write-back needs no tool call.
 */
export const PROTOCOL_BLOCK_V14 = PROTOCOL_BLOCK_V13.replace(
  '  the session decides and changes — `sofar_end_session` carries all of it.\n',
  `  the session decides and changes — \`sofar_end_session\` carries all of it.
  One write cannot wait: when work you handed to a background agent or a
  workflow lands (you merge or accept it), mark its tasks done then — one
  \`sofar_update_task\` call, ids comma-separated (\`"task_id":"m1,m2"\`).
`,
)

/** One exact cut, or a loud failure: a block derived from a ledger entry never drifts silently. */
function cut(block: string, from: string, to: string): string {
  if (!block.includes(from)) throw new Error(`protocol block derivation: missing ${JSON.stringify(from.slice(0, 40))}`)
  return block.replace(from, to)
}

/**
 * felt-latency L3: V14 with its situational clauses (PLAN, LINKS, DRIVING —
 * 2.2 of its 5.3 KB) paged out to the prompt hook (core/paged-clauses.ts),
 * which serves each with the first prompt that calls for it. PAGED_POINTER
 * stands where PLAN and LINKS stood; it is also the marker that tells the hook
 * this CLAUDE.md no longer says them.
 */
export const PROTOCOL_BLOCK_V15 = cut(
  cut(PROTOCOL_BLOCK_V14, PAGED_CLAUSES.plan + PAGED_CLAUSES.links, PAGED_POINTER),
  PAGED_CLAUSES.driving,
  '',
)

/**
 * r4-fixes A1 (SPEC §In-band write-back): the write-back is the fenced block
 * the final reply ends with, filed by the Stop hook — no start call and no
 * sofar tool call mid-session. V13 (0.34's block) stays whole underneath and
 * is what SOFAR_WRITEBACK=tool installs.
 */
export const INLINE_WRITEBACK = {
  claude: {
    start: [
      `  On Claude Code, sofar's tools adopt this session from its own id: there is
  no start call. Elsewhere, call \`sofar_start_session\` first with the
  \`session_id\` from the injected "Session:" line — it pins which record
  your writes land in and attaches them to YOUR session.`,
      `  There is no start call: sofar's hooks know this session, and the block
  you end with (BEFORE FINISHING) files under it. Only before a sofar tool
  on a host that has not adopted this session (anything but Claude Code),
  call \`sofar_start_session\` with the \`session_id\` from the injected
  "Session:" line.`,
    ],
    during: [
      `  the session decides and changes — \`sofar_end_session\` carries all of it.`,
      `  the session decides and changes — your write-back block carries all of
  it, task status changes included, so no sofar tool call is needed.`,
    ],
    finish: [
      `- BEFORE FINISHING: write back with ONE \`sofar_end_session\` call —
  summary and next action, plus the session's \`decisions\` (each as
  sofar_log_decision's arguments), \`tasks\` (status changes; a task the
  plan lacks, with its \`title\`), \`phases\`, \`memories\` (operational
  facts every later session needs: a release command, a failure mode and
  its diagnosis, a convention) and \`notes\`. The Stop hook blocks sessions
  that skip this.`,
      `- BEFORE FINISHING: end your final reply with ONE fenced \`sofar\` block —
  the write-back. The Stop hook files it; nothing else is needed:
  \`\`\`sofar
  {"summary":"<what happened, and why>","next_action":"<the single next step>",
   "tasks":[{"task_id":"2.3","status":"done","note":"<evidence>"}],
   "decisions":[{"chose":"…","over":"…","because":"<≤280 chars>"}],
   "memories":["<operational fact>"],"notes":["<finding>"]}
  \`\`\`
  Its fields are \`sofar_end_session\`'s: \`decisions\` each as
  sofar_log_decision's arguments, \`tasks\` (status changes; a task the plan
  lacks, with its \`title\`), \`phases\`, \`memories\` (operational facts
  every later session needs: a release command, a failure mode and its
  diagnosis, a convention), \`notes\`, \`brief_append\`. Quote the operator by
  prompt id (\`"quote":"P3"\`). Keep it last and compact; if sofar asks for a
  repair, end your next reply with the corrected block, whole. One
  \`sofar_end_session\` call does the same; the Stop hook blocks a session
  that writes back neither way.`,
    ],
  },
} as const

export const PROTOCOL_BLOCK = PROTOCOL_BLOCK_V13.replace(...INLINE_WRITEBACK.claude.start)
  .replace(...INLINE_WRITEBACK.claude.during)
  .replace(...INLINE_WRITEBACK.claude.finish)

/**
 * invisible-layer 1.5 (D1): V15 under the quiet Stop. The Stop hook files the
 * write-back from the final reply, so the block stops asking for a call it no
 * longer holds the session for, and asks for the tool only for what a reply
 * cannot carry. V15 stays the strict arm's block (`SOFAR_STOP=strict`).
 */
export const PROTOCOL_BLOCK_V16 = cut(
  PROTOCOL_BLOCK_V15,
  INLINE_WRITEBACK.claude.finish[0],
  `- BEFORE FINISHING: no call is needed. The Stop hook files the write-back
  from your final reply: its first paragraph is the summary, a \`Next:\` line
  the next action. Call \`sofar_end_session\` once, at wrap-up, only for what
  a reply cannot carry: \`decisions\`, \`tasks\`, \`phases\`, \`memories\`
  (facts every later session needs) and \`notes\`.`,
)

/**
 * The CLAUDE.md block for a write-back mode: under the tool write-back,
 * Claude Code's default (r4-fixes H5, D61; felt-latency L3), V16 under the
 * quiet Stop (invisible-layer 1.5) and V15 under a strict one. The inline
 * block keeps every clause: the hook pages nothing in for a CLAUDE.md without
 * PAGED_POINTER.
 */
export function protocolBlock(mode: WritebackMode = writebackModeFor('claude-code'), quiet: boolean = stopQuiet()): string {
  if (mode === 'inline') return PROTOCOL_BLOCK
  return quiet ? PROTOCOL_BLOCK_V16 : PROTOCOL_BLOCK_V15
}

/** Blocks init may refresh in a mode: the ledger, plus the other mode's current block. */
export function shippedProtocolBlocks(mode: WritebackMode = writebackModeFor('claude-code')): readonly string[] {
  return mode === 'inline' ? SHIPPED_PROTOCOL_BLOCKS : [...SHIPPED_PROTOCOL_BLOCKS, PROTOCOL_BLOCK]
}

/** Superseded CLAUDE.md blocks, oldest first. */
export const SHIPPED_PROTOCOL_BLOCKS: readonly string[] = [
  PROTOCOL_BLOCK_V1,
  PROTOCOL_BLOCK_V2,
  PROTOCOL_BLOCK_V3,
  PROTOCOL_BLOCK_V4,
  PROTOCOL_BLOCK_V5,
  PROTOCOL_BLOCK_V6,
  PROTOCOL_BLOCK_V7,
  PROTOCOL_BLOCK_V8,
  PROTOCOL_BLOCK_V9,
  PROTOCOL_BLOCK_V10,
  PROTOCOL_BLOCK_V11,
  PROTOCOL_BLOCK_V12,
  PROTOCOL_BLOCK_V13,
  PROTOCOL_BLOCK_V14,
  PROTOCOL_BLOCK_V15,
  PROTOCOL_BLOCK_V16,
]

/**
 * The AGENTS.md convention dialect (task 5.1, BD31) — the same three BD19
 * total-jurisdiction clauses, but a CLI-only loop: AGENTS.md readers
 * (OpenCode, Codex, plain shells) cannot be assumed to have MCP, so every
 * step goes through \`sofar status\` / \`sofar event append\`. No hook
 * enforces write-back for these tools, hence the MANDATORY clause (the
 * compensating control — see docs/opencode-adapter.md).
 */
export const AGENTS_PROTOCOL_BLOCK_V1 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Drive
the whole loop with the \`sofar\` CLI — no MCP support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, or ad-hoc notes. If it is worth keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop (every write is one \`sofar event append\` call):
- BEFORE any work: run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- START: pick one unique session id, reuse it for every append this
  session, and register it:
  \`sofar event append --type session_started --session <session-id> --source opencode --payload '{"tool":"opencode"}'\`
  (put your tool's name in --source and the payload).
- DURING: log work as it happens with \`sofar event append --session <session-id> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append --type session_ended --session <session-id> --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/**
 * Superseded by peer-messaging 3.1, in lockstep with PROTOCOL_BLOCK_V3 — the
 * two dialects carry the SAME three clauses and must not drift. Kept
 * byte-exact — see the ledger note.
 */
export const AGENTS_PROTOCOL_BLOCK_V2 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Drive
the whole loop with the \`sofar\` CLI — no MCP support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, or ad-hoc notes. If it is worth keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop (every write is one \`sofar event append\` call):
- BEFORE any work: run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- START: pick one unique session id, reuse it for every append this
  session, and register it:
  \`sofar event append --type session_started --session <session-id> --source opencode --payload '{"tool":"opencode"}'\`
  (put your tool's name in --source and the payload).
- DURING: log work as it happens with \`sofar event append --session <session-id> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
- DURING, for operational facts: a release command, a failure mode and how
  it is diagnosed, a convention every later session needs is NOT a decision.
  Promote it the moment you learn it with \`sofar remember "<fact>"\`, or it
  lives only in your own context and dies with the session.
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append --type session_ended --session <session-id> --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/**
 * Superseded by session-orientation 1.1, in lockstep with PROTOCOL_BLOCK_V4 —
 * the CLI dialect never named the record an append lands in. Kept byte-exact
 * — see the ledger note.
 */
export const AGENTS_PROTOCOL_BLOCK_V3 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Drive
the whole loop with the \`sofar\` CLI — no MCP support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop (every write is one \`sofar event append\` call):
- BEFORE any work: run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- START: pick one unique session id, reuse it for every append this
  session, and register it:
  \`sofar event append --type session_started --session <session-id> --source opencode --payload '{"tool":"opencode"}'\`
  (put your tool's name in --source and the payload).
- DURING: log work as it happens with \`sofar event append --session <session-id> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
- DURING, for operational facts: a release command, a failure mode and how
  it is diagnosed, a convention every later session needs is NOT a decision.
  Promote it the moment you learn it with \`sofar remember "<fact>"\`, or it
  lives only in your own context and dies with the session.
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append --type session_ended --session <session-id> --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/**
 * Superseded by in-session-drive 2.4, in lockstep with PROTOCOL_BLOCK_V5 — the
 * DRIVING clause. Kept byte-exact — see the ledger note.
 */
export const AGENTS_PROTOCOL_BLOCK_V4 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Drive
the whole loop with the \`sofar\` CLI — no MCP support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop (every write is one \`sofar event append\` call):
- BEFORE any work: run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- RECORD: every append takes an optional LEADING slug —
  \`sofar event append <slug> --type …\` — naming the record it lands in.
  Omit it and the write follows the current branch's binding, which is not
  the same thing as the record you registered in and can move mid-session.
  So decide the slug once, before the first append, and pass it on EVERY
  append this session — above all on the session_ended one, because a
  write-back filed in the wrong record is the event the next session reads
  first. If the work belongs to a record other than the one \`sofar status\`
  shows, that is the slug to pass, every time; there is no session-level
  re-homing on this path. \`sofar remember\` takes the same record as
  \`--initiative <slug>\`, and follows the branch without it.
- START: pick one unique session id, reuse it for every append this
  session, and register it:
  \`sofar event append <slug> --type session_started --session <session-id> --source opencode --payload '{"tool":"opencode"}'\`
  (put your tool's name in --source and the payload).
- DURING: log work as it happens with \`sofar event append <slug> --session <session-id> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
- DURING, for operational facts: a release command, a failure mode and how
  it is diagnosed, a convention every later session needs is NOT a decision.
  Promote it the moment you learn it with \`sofar remember "<fact>"\`, or it
  lives only in your own context and dies with the session.
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append <slug> --type session_ended --session <session-id> --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/** Shipped in 0.32.0 (in-session-drive 2.4): V4 plus the DRIVING clause. */
export const AGENTS_PROTOCOL_BLOCK_V5 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Drive
the whole loop with the \`sofar\` CLI — no MCP support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug>\` before proceeding.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop (every write is one \`sofar event append\` call):
- BEFORE any work: run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- RECORD: every append takes an optional LEADING slug —
  \`sofar event append <slug> --type …\` — naming the record it lands in.
  Omit it and the write follows the current branch's binding, which is not
  the same thing as the record you registered in and can move mid-session.
  So decide the slug once, before the first append, and pass it on EVERY
  append this session — above all on the session_ended one, because a
  write-back filed in the wrong record is the event the next session reads
  first. If the work belongs to a record other than the one \`sofar status\`
  shows, that is the slug to pass, every time; there is no session-level
  re-homing on this path. \`sofar remember\` takes the same record as
  \`--initiative <slug>\`, and follows the branch without it.
- START: pick one unique session id, reuse it for every append this
  session, and register it:
  \`sofar event append <slug> --type session_started --session <session-id> --source opencode --payload '{"tool":"opencode"}'\`
  (put your tool's name in --source and the payload).
- DURING: log work as it happens with \`sofar event append <slug> --session <session-id> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
- DURING, for operational facts: a release command, a failure mode and how
  it is diagnosed, a convention every later session needs is NOT a decision.
  Promote it the moment you learn it with \`sofar remember "<fact>"\`, or it
  lives only in your own context and dies with the session.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST (the session_ended append
  below) — the run's first session resumes from your next_action — then
  start it with \`sofar drive <slug> --detach\`, adding \`--allow\` for what
  proving a task needs (the test command) and \`--session-timeout\`. Relay
  what it prints: the run id, every warning, how to stop it. Do not append
  to that record again while the run goes. \`sofar drive <slug> --stop\`
  ends it. A sandbox with no network cannot host a run.
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append <slug> --type session_ended --session <session-id> --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/**
 * Built in r1-fixes 1.3 (not in a stable release; installed by local candidate
 * builds and the round-2 bench worktrees): V5 plus \`--goal\`, the PLAN step,
 * phase status and the \`sofar event types\` reference.
 */
export const AGENTS_PROTOCOL_BLOCK_V6 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Drive
the whole loop with the \`sofar\` CLI — no MCP support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug> --goal "<one line>"\` before proceeding, then
   append its plan (PLAN below). One initiative per project or roadmap —
   its features and roadmap items are phases and tasks inside it, never
   initiatives of their own.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop (every write is one \`sofar event append\` call):
- BEFORE any work: run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- RECORD: every append takes an optional LEADING slug —
  \`sofar event append <slug> --type …\` — naming the record it lands in.
  Omit it and the write follows the current branch's binding, which is not
  the same thing as the record you registered in and can move mid-session.
  So decide the slug once, before the first append, and pass it on EVERY
  append this session — above all on the session_ended one, because a
  write-back filed in the wrong record is the event the next session reads
  first. If the work belongs to a record other than the one \`sofar status\`
  shows, that is the slug to pass, every time; there is no session-level
  re-homing on this path. \`sofar remember\` takes the same record as
  \`--initiative <slug>\`, and follows the branch without it.
- START: pick one unique session id, reuse it for every append this
  session, and register it (repeating it is a harmless no-op):
  \`sofar event append <slug> --type session_started --session <session-id> --source <tool> --payload '{"tool":"<tool>"}'\`
  (<tool> is your agent's name — codex, cursor, opencode; any name works).
- PLAN: a new initiative gets its plan before the first edit, and a plan
  is replanned the same way when phases or tasks change. plan_updated is
  a FULL replace — resend every phase and task, with statuses, each time:
  \`sofar event append <slug> --session <session-id> --source <tool> --type plan_updated --payload '{"plan":{"goal":"<goal>","phases":[{"name":"Phase 1 — <name>","status":"active","tasks":[{"id":"1.1","title":"<task>","status":"pending"}]}]}}'\`
- DURING: log work as it happens with \`sofar event append <slug> --session <session-id> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked|dropped"}'\`
  phase status: \`--type phase_status_changed --payload '{"phase":"<phase name as in the plan>","status":"active|done"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
  Every other event type, its fields and who writes it: \`sofar event types\`.
- DURING, for operational facts: a release command, a failure mode and how
  it is diagnosed, a convention every later session needs is NOT a decision.
  Promote it the moment you learn it with \`sofar remember "<fact>"\`, or it
  lives only in your own context and dies with the session.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST (the session_ended append
  below) — the run's first session resumes from your next_action — then
  start it with \`sofar drive <slug> --detach\`, adding \`--allow\` for what
  proving a task needs (the test command) and \`--session-timeout\`. Relay
  what it prints: the run id, every warning, how to stop it. Do not append
  to that record again while the run goes. \`sofar drive <slug> --stop\`
  ends it. A sandbox with no network cannot host a run.
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append <slug> --type session_ended --session <session-id> --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/**
 * The AGENTS.md convention dialect (task 5.1, BD31) — the same three BD19
 * total-jurisdiction clauses, but a CLI-only loop: AGENTS.md readers
 * (OpenCode, Codex, plain shells) cannot be assumed to have MCP, so every
 * step goes through \`sofar status\` / \`sofar event append\`. No hook
 * enforces write-back for these tools, hence the MANDATORY clause (the
 * compensating control — see docs/opencode-adapter.md).
 *
 * Clause 1 names messages in lockstep with PROTOCOL_BLOCK (peer-messaging
 * 3.1). The wording is deliberately tool-agnostic: an OpenCode or Codex
 * session cannot receive a Claude Code peer message, but the hazard the
 * clause guards against is any finding that arrives as transient text between
 * sessions, and the two dialects stating the same three clauses differently
 * would be worse than either statement alone.
 *
 * The RECORD line is this dialect's half of session-orientation 1.1, and the
 * hazard is sharper here than under MCP. \`sofar event append\` takes the slug
 * as a leading positional and resolves it through \`ctx.resolveInitiative\`,
 * which consults the BRANCH and never the session's home — so the CLI has no
 * re-homing at all, and no home to re-home to. The slug is per-append or it is
 * the branch's, every time. That makes the omission the older blocks shipped
 * unrecoverable rather than merely untidy: an agent that registered its
 * session_started under one record and then let the branch move sends the
 * session_ended somewhere else, and the MANDATORY write-back these tools have
 * instead of a Stop hook lands in a record nobody is reading.
 */
/**
 * V7: the AGENTS block before r1-fixes 2.5 added the "payload prose is WHY"
 * clause to DURING (D24).
 * Kept byte-exact — see the ledger note.
 */
const AGENTS_PROTOCOL_BLOCK_V7 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Drive
the whole loop with the \`sofar\` CLI — no MCP support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug> --goal "<one line>"\` before proceeding, then
   append its plan (PLAN below). One initiative per project or roadmap —
   its features and roadmap items are phases and tasks inside it, never
   initiatives of their own.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop (every write is one \`sofar event append\` call):
- BEFORE any work: run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- RECORD: every append takes an optional LEADING slug —
  \`sofar event append <slug> --type …\` — naming the record it lands in.
  Omit it and the write follows the current branch's binding, which is not
  the same thing as the record you registered in and can move mid-session.
  So decide the slug once, before the first append, and pass it on EVERY
  append this session — above all on the session_ended one, because a
  write-back filed in the wrong record is the event the next session reads
  first. If the work belongs to a record other than the one \`sofar status\`
  shows, that is the slug to pass, every time; there is no session-level
  re-homing on this path. \`sofar remember\` takes the same record as
  \`--initiative <slug>\`, and follows the branch without it.
- START: pick one unique session id, reuse it for every append this
  session, and register it (repeating it is a harmless no-op):
  \`sofar event append <slug> --type session_started --session <session-id> --source <tool> --payload '{"tool":"<tool>"}'\`
  (<tool> is your agent's name — codex, cursor, opencode; any name works).
- PLAN: a new initiative gets its plan before the first edit, and a plan
  is replanned the same way when phases or tasks change. plan_updated is
  a FULL replace — resend every phase and task, with statuses, each time:
  \`sofar event append <slug> --session <session-id> --source <tool> --type plan_updated --payload '{"plan":{"goal":"<goal>","phases":[{"name":"Phase 1 — <name>","status":"active","tasks":[{"id":"1.1","title":"<task>","status":"pending"}]}]}}'\`
- DURING: log work as it happens with \`sofar event append <slug> --session <session-id> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked|dropped"}'\`
  phase status: \`--type phase_status_changed --payload '{"phase":"<phase name as in the plan>","status":"active|done"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
  Every other event type, its fields and who writes it: \`sofar event types\`.
  Quotes, apostrophes or newlines in a payload: skip the shell quoting and
  pass it on stdin under a quoted heredoc (\`--payload @<file>\` reads a file):
      sofar event append <slug> --session <session-id> --source <tool> --type note_added --payload - <<'EOF'
      {"text":"it's fine to write \\"anything\\" here"}
      EOF
- DURING, for operational facts: a release command, a failure mode and how
  it is diagnosed, a convention every later session needs is NOT a decision.
  Promote it the moment you learn it with \`sofar remember "<fact>"\` (text
  with quotes: \`sofar remember - <<'EOF'\` … \`EOF\`), or it lives only in
  your own context and dies with the session. An outdated fact is replaced,
  never edited: \`sofar remember "<fact>" --supersedes "<slug> M<n>"\`.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST (the session_ended append
  below) — the run's first session resumes from your next_action — then
  start it with \`sofar drive <slug> --detach\`, adding \`--allow\` for what
  proving a task needs (the test command) and \`--session-timeout\`. Relay
  what it prints: the run id, every warning, how to stop it. Do not append
  to that record again while the run goes. \`sofar drive <slug> --stop\`
  ends it. A sandbox with no network cannot host a run.
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append <slug> --type session_ended --session <session-id> --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/**
 * V8: r1-fixes 6.7's block (D37), which the 0.33.0-rc.2 candidate carries,
 * before agents-parity 2.3 named Codex in its two facts and stated the Stop
 * gate. Kept byte-exact — see the ledger note.
 */
const AGENTS_PROTOCOL_BLOCK_V8 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Any
agent can drive the whole loop with the \`sofar\` CLI below — no MCP
support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug> --goal "<one line>"\` before proceeding, then
   append its plan (PLAN below). One initiative per project or roadmap —
   its features and roadmap items are phases and tasks inside it, never
   initiatives of their own.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Two facts about THIS session decide how you use the loop:
- INJECTED: a "# Sofar status" block with a "Session:" line is already
  in your context — sofar's hooks loaded the record (Cursor, Claude Code).
  Orient from it; do NOT run \`sofar status\` to read it again.
- MCP TOOLS: \`sofar_*\` tools are available (Cursor lists them once the
  operator approves the sofar MCP server). Then write through them, not the
  CLI: call \`sofar_start_session\` first with the \`session_id\` from the
  "Session:" line, and finish with ONE \`sofar_end_session\` call — summary
  and next action, plus the session's \`decisions\`, \`tasks\`, \`phases\`,
  \`memories\` and \`notes\`. A memory is an operational fact every later
  session needs (a release command, a failure mode and its diagnosis, a
  convention); anything about this work is a note.
Without MCP tools, every write is one \`sofar event append\` call:

Session loop on the CLI:
- BEFORE any work: unless the record is already INJECTED (above),
  run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- RECORD: every append takes an optional LEADING slug —
  \`sofar event append <slug> --type …\` — naming the record it lands in.
  Omit it and the write follows the current branch's binding, which is not
  the same thing as the record you registered in and can move mid-session.
  So decide the slug once, before the first append, and pass it on EVERY
  append this session — above all on the session_ended one, because a
  write-back filed in the wrong record is the event the next session reads
  first. If the work belongs to a record other than the one \`sofar status\`
  shows, that is the slug to pass, every time; there is no session-level
  re-homing on this path. \`sofar remember\` takes the same record as
  \`--initiative <slug>\`, and follows the branch without it.
- START: register this session WITHOUT --session (repeating it is a
  harmless no-op):
  \`sofar event append <slug> --type session_started --source <tool> --payload '{"tool":"<tool>"}'\`
  (<tool> is your agent's name — codex, cursor, opencode; any name works).
  sofar joins the session your hooks already registered, or starts one and
  prints its id, and every append without --session lands in that same
  session — so never invent an id. Only when two sessions share this
  worktree at once does each pass its own \`--session <id>\` on every append.
- PLAN: a new initiative gets its plan before the first edit, and a plan
  is replanned the same way when phases or tasks change. plan_updated is
  a FULL replace — resend every phase and task, with statuses, each time:
  \`sofar event append <slug> --source <tool> --type plan_updated --payload '{"plan":{"goal":"<goal>","phases":[{"name":"Phase 1 — <name>","status":"active","tasks":[{"id":"1.1","title":"<task>","status":"pending"}]}]}}'\`
- DURING: log work as it happens with \`sofar event append <slug> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked|dropped"}'\`
  phase status: \`--type phase_status_changed --payload '{"phase":"<phase name as in the plan>","status":"active|done"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"...","rule":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
  A decision's "rule" is ONE short imperative every later session must obey.
  Add it when the operator states the choice for the whole project —
  \`sofar status\` shows it to every later session as a standing constraint.
  Omit it for a one-off choice.
  Every other event type, its fields and who writes it: \`sofar event types\`.
  Payload prose is WHY: files, commands, test outcomes and commits are
  captured by hooks and derived, never restated.
  Quotes, apostrophes or newlines in a payload: skip the shell quoting and
  pass it on stdin under a quoted heredoc (\`--payload @<file>\` reads a file):
      sofar event append <slug> --source <tool> --type note_added --payload - <<'EOF'
      {"text":"it's fine to write \\"anything\\" here"}
      EOF
- DURING, for operational facts: a release command, a failure mode and how
  it is diagnosed, a convention every later session needs is NOT a decision.
  Promote it the moment you learn it with \`sofar remember "<fact>"\` (text
  with quotes: \`sofar remember - <<'EOF'\` … \`EOF\`), or it lives only in
  your own context and dies with the session. An outdated fact is replaced,
  never edited: \`sofar remember "<fact>" --supersedes "<slug> M<n>"\`.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST (the session_ended append
  below) — the run's first session resumes from your next_action — then
  start it with \`sofar drive <slug> --detach\`, adding \`--allow\` for what
  proving a task needs (the test command) and \`--session-timeout\`. Relay
  what it prints: the run id, every warning, how to stop it. Do not append
  to that record again while the run goes. \`sofar drive <slug> --stop\`
  ends it. A sandbox with no network cannot host a run.
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append <slug> --type session_ended --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/**
 * V9: agents-parity 2.3's block (D8), which 0.34.0-rc.3 ships, before 3.3 had
 * START tell a session to check the id an append prints. Kept byte-exact —
 * see the ledger note.
 */
const AGENTS_PROTOCOL_BLOCK_V9 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Any
agent can drive the whole loop with the \`sofar\` CLI below — no MCP
support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug> --goal "<one line>"\` before proceeding, then
   append its plan (PLAN below). One initiative per project or roadmap —
   its features and roadmap items are phases and tasks inside it, never
   initiatives of their own.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Two facts about THIS session decide how you use the loop:
- INJECTED: a "# Sofar status" block with a "Session:" line is already
  in your context — sofar's hooks loaded the record (Cursor, Codex,
  Claude Code). Orient from it; do NOT run \`sofar status\` to read it again.
  Their Stop hook blocks a session that ends without writing back.
- MCP TOOLS: \`sofar_*\` tools are available (Cursor lists them once the
  operator approves the sofar MCP server; Codex loads them from a trusted
  project's \`.codex/config.toml\`). Then write through them, not the
  CLI: call \`sofar_start_session\` first with the \`session_id\` from the
  "Session:" line, and finish with ONE \`sofar_end_session\` call — summary
  and next action, plus the session's \`decisions\`, \`tasks\`, \`phases\`,
  \`memories\` and \`notes\`. A memory is an operational fact every later
  session needs (a release command, a failure mode and its diagnosis, a
  convention); anything about this work is a note.
Without MCP tools, every write is one \`sofar event append\` call:

Session loop on the CLI:
- BEFORE any work: unless the record is already INJECTED (above),
  run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- RECORD: every append takes an optional LEADING slug —
  \`sofar event append <slug> --type …\` — naming the record it lands in.
  Omit it and the write follows the current branch's binding, which is not
  the same thing as the record you registered in and can move mid-session.
  So decide the slug once, before the first append, and pass it on EVERY
  append this session — above all on the session_ended one, because a
  write-back filed in the wrong record is the event the next session reads
  first. If the work belongs to a record other than the one \`sofar status\`
  shows, that is the slug to pass, every time; there is no session-level
  re-homing on this path. \`sofar remember\` takes the same record as
  \`--initiative <slug>\`, and follows the branch without it.
- START: register this session WITHOUT --session (repeating it is a
  harmless no-op):
  \`sofar event append <slug> --type session_started --source <tool> --payload '{"tool":"<tool>"}'\`
  (<tool> is your agent's name — codex, cursor, opencode; any name works).
  sofar joins the session your hooks already registered, or starts one and
  prints its id, and every append without --session lands in that same
  session — so never invent an id. Only when two sessions share this
  worktree at once does each pass its own \`--session <id>\` on every append.
- PLAN: a new initiative gets its plan before the first edit, and a plan
  is replanned the same way when phases or tasks change. plan_updated is
  a FULL replace — resend every phase and task, with statuses, each time:
  \`sofar event append <slug> --source <tool> --type plan_updated --payload '{"plan":{"goal":"<goal>","phases":[{"name":"Phase 1 — <name>","status":"active","tasks":[{"id":"1.1","title":"<task>","status":"pending"}]}]}}'\`
- DURING: log work as it happens with \`sofar event append <slug> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked|dropped"}'\`
  phase status: \`--type phase_status_changed --payload '{"phase":"<phase name as in the plan>","status":"active|done"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"...","rule":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
  A decision's "rule" is ONE short imperative every later session must obey.
  Add it when the operator states the choice for the whole project —
  \`sofar status\` shows it to every later session as a standing constraint.
  Omit it for a one-off choice.
  Every other event type, its fields and who writes it: \`sofar event types\`.
  Payload prose is WHY: files, commands, test outcomes and commits are
  captured by hooks and derived, never restated.
  Quotes, apostrophes or newlines in a payload: skip the shell quoting and
  pass it on stdin under a quoted heredoc (\`--payload @<file>\` reads a file):
      sofar event append <slug> --source <tool> --type note_added --payload - <<'EOF'
      {"text":"it's fine to write \\"anything\\" here"}
      EOF
- DURING, for operational facts: a release command, a failure mode and how
  it is diagnosed, a convention every later session needs is NOT a decision.
  Promote it the moment you learn it with \`sofar remember "<fact>"\` (text
  with quotes: \`sofar remember - <<'EOF'\` … \`EOF\`), or it lives only in
  your own context and dies with the session. An outdated fact is replaced,
  never edited: \`sofar remember "<fact>" --supersedes "<slug> M<n>"\`.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST (the session_ended append
  below) — the run's first session resumes from your next_action — then
  start it with \`sofar drive <slug> --detach\`, adding \`--allow\` for what
  proving a task needs (the test command) and \`--session-timeout\`. Relay
  what it prints: the run id, every warning, how to stop it. When it says
  keep-awake is unset, ask the operator and save the answer with
  \`sofar drive --keep-awake-setting on|off\`. If your shell can run a
  command in the background, run \`sofar drive <slug> --await\` there: it
  prints ONE line when the run stops or its driver dies, and exits — relay
  it (a needs_user stop carries the operator's question). If it cannot,
  tell the operator the run shows in \`sofar status\`, and on each prompt
  where sofar's hooks run. Do not append to that record again while the
  run goes. \`sofar drive <slug> --stop\` ends it. A sandbox with no
  network cannot host a run.
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append <slug> --type session_ended --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/**
 * Codex reads AGENTS.md and not CLAUDE.md (agents-parity 2.3, D8), so this
 * block alone must tell a hooked, MCP-equipped Codex session what the
 * CLAUDE.md block tells Claude Code: orient from the injected record, write
 * through the tools, and expect the Stop gate. Both facts name Codex, and
 * INJECTED carries CLAUDE.md's gate sentence, since the gate rides the same
 * hooks that inject. The CLI loop below is unchanged.
 *
 * START (agents-parity 3.3): a session checks the id each append prints
 * against its "Session:" line. Live 3.2's Codex write-back landed under `cli`
 * and nothing in the block told the agent to look.
 */
export const AGENTS_PROTOCOL_BLOCK_V10 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Any
agent can drive the whole loop with the \`sofar\` CLI below — no MCP
support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug> --goal "<one line>"\` before proceeding, then
   append its plan (PLAN below). One initiative per project or roadmap —
   its features and roadmap items are phases and tasks inside it, never
   initiatives of their own.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Two facts about THIS session decide how you use the loop:
- INJECTED: a "# Sofar status" block with a "Session:" line is already
  in your context — sofar's hooks loaded the record (Cursor, Codex,
  Claude Code). Orient from it; do NOT run \`sofar status\` to read it again.
  Their Stop hook blocks a session that ends without writing back.
- MCP TOOLS: \`sofar_*\` tools are available (Cursor lists them once the
  operator approves the sofar MCP server; Codex loads them from a trusted
  project's \`.codex/config.toml\`). Then write through them, not the
  CLI: call \`sofar_start_session\` first with the \`session_id\` from the
  "Session:" line, and finish with ONE \`sofar_end_session\` call — summary
  and next action, plus the session's \`decisions\`, \`tasks\`, \`phases\`,
  \`memories\` and \`notes\`. A memory is an operational fact every later
  session needs (a release command, a failure mode and its diagnosis, a
  convention); anything about this work is a note.
Without MCP tools, every write is one \`sofar event append\` call:

Session loop on the CLI:
- BEFORE any work: unless the record is already INJECTED (above),
  run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- RECORD: every append takes an optional LEADING slug —
  \`sofar event append <slug> --type …\` — naming the record it lands in.
  Omit it and the write follows the current branch's binding, which is not
  the same thing as the record you registered in and can move mid-session.
  So decide the slug once, before the first append, and pass it on EVERY
  append this session — above all on the session_ended one, because a
  write-back filed in the wrong record is the event the next session reads
  first. If the work belongs to a record other than the one \`sofar status\`
  shows, that is the slug to pass, every time; there is no session-level
  re-homing on this path. \`sofar remember\` takes the same record as
  \`--initiative <slug>\`, and follows the branch without it.
- START: register this session WITHOUT --session (repeating it is a
  harmless no-op):
  \`sofar event append <slug> --type session_started --source <tool> --payload '{"tool":"<tool>"}'\`
  (<tool> is your agent's name — codex, cursor, opencode; any name works).
  sofar joins the session your hooks already registered, or starts one and
  prints its id, and every append without --session lands in that same
  session — so never invent an id. Each append prints the session it
  landed in; if that is not the id on your "Session:" line, pass
  \`--session <that id>\` on every append from then on (two sessions
  sharing this worktree at once must each pass their own).
- PLAN: a new initiative gets its plan before the first edit, and a plan
  is replanned the same way when phases or tasks change. plan_updated is
  a FULL replace — resend every phase and task, with statuses, each time:
  \`sofar event append <slug> --source <tool> --type plan_updated --payload '{"plan":{"goal":"<goal>","phases":[{"name":"Phase 1 — <name>","status":"active","tasks":[{"id":"1.1","title":"<task>","status":"pending"}]}]}}'\`
- DURING: log work as it happens with \`sofar event append <slug> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked|dropped"}'\`
  phase status: \`--type phase_status_changed --payload '{"phase":"<phase name as in the plan>","status":"active|done"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"...","rule":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
  A decision's "rule" is ONE short imperative every later session must obey.
  Add it when the operator states the choice for the whole project —
  \`sofar status\` shows it to every later session as a standing constraint.
  Omit it for a one-off choice.
  Every other event type, its fields and who writes it: \`sofar event types\`.
  Payload prose is WHY: files, commands, test outcomes and commits are
  captured by hooks and derived, never restated.
  Quotes, apostrophes or newlines in a payload: skip the shell quoting and
  pass it on stdin under a quoted heredoc (\`--payload @<file>\` reads a file):
      sofar event append <slug> --source <tool> --type note_added --payload - <<'EOF'
      {"text":"it's fine to write \\"anything\\" here"}
      EOF
- DURING, for operational facts: a release command, a failure mode and how
  it is diagnosed, a convention every later session needs is NOT a decision.
  Promote it the moment you learn it with \`sofar remember "<fact>"\` (text
  with quotes: \`sofar remember - <<'EOF'\` … \`EOF\`), or it lives only in
  your own context and dies with the session. An outdated fact is replaced,
  never edited: \`sofar remember "<fact>" --supersedes "<slug> M<n>"\`.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST (the session_ended append
  below) — the run's first session resumes from your next_action — then
  start it with \`sofar drive <slug> --detach\`, adding \`--allow\` for what
  proving a task needs (the test command) and \`--session-timeout\`. Relay
  what it prints: the run id, every warning, how to stop it. When it says
  keep-awake is unset, ask the operator and save the answer with
  \`sofar drive --keep-awake-setting on|off\`. If your shell can run a
  command in the background, run \`sofar drive <slug> --await\` there: it
  prints ONE line when the run stops or its driver dies, and exits — relay
  it (a needs_user stop carries the operator's question). If it cannot,
  tell the operator the run shows in \`sofar status\`, and on each prompt
  where sofar's hooks run. Do not append to that record again while the
  run goes. \`sofar drive <slug> --stop\` ends it. A sandbox with no
  network cannot host a run.
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append <slug> --type session_ended --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/**
 * r1-fixes 4.6 (L36): PLAN names the brief — the operator's roadmap or spec,
 * verbatim, before decomposition. Everything else is V10.
 */
export const AGENTS_PROTOCOL_BLOCK_V11 = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`. Any
agent can drive the whole loop with the \`sofar\` CLI below — no MCP
support is required.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run \`sofar new <slug> --goal "<one line>"\` before proceeding, then
   append its plan (PLAN below). One initiative per project or roadmap —
   its features and roadmap items are phases and tasks inside it, never
   initiatives of their own.
3. Bindings (\`.sofar/bindings.json\`) resolve which record a session
   serves — the current git branch selects the initiative.

Two facts about THIS session decide how you use the loop:
- INJECTED: a "# Sofar status" block with a "Session:" line is already
  in your context — sofar's hooks loaded the record (Cursor, Codex,
  Claude Code). Orient from it; do NOT run \`sofar status\` to read it again.
  Their Stop hook blocks a session that ends without writing back.
- MCP TOOLS: \`sofar_*\` tools are available (Cursor lists them once the
  operator approves the sofar MCP server; Codex loads them from a trusted
  project's \`.codex/config.toml\`). Then write through them, not the
  CLI: call \`sofar_start_session\` first with the \`session_id\` from the
  "Session:" line, and finish with ONE \`sofar_end_session\` call — summary
  and next action, plus the session's \`decisions\`, \`tasks\`, \`phases\`,
  \`memories\` and \`notes\`. A memory is an operational fact every later
  session needs (a release command, a failure mode and its diagnosis, a
  convention); anything about this work is a note.
Without MCP tools, every write is one \`sofar event append\` call:

Session loop on the CLI:
- BEFORE any work: unless the record is already INJECTED (above),
  run \`sofar status\` and orient from it. Detail lives
  in \`.sofar/initiatives/<slug>/plan.md\` and \`decisions.md\`. Do not
  ask for context the record already answers.
- RECORD: every append takes an optional LEADING slug —
  \`sofar event append <slug> --type …\` — naming the record it lands in.
  Omit it and the write follows the current branch's binding, which is not
  the same thing as the record you registered in and can move mid-session.
  So decide the slug once, before the first append, and pass it on EVERY
  append this session — above all on the session_ended one, because a
  write-back filed in the wrong record is the event the next session reads
  first. If the work belongs to a record other than the one \`sofar status\`
  shows, that is the slug to pass, every time; there is no session-level
  re-homing on this path. \`sofar remember\` takes the same record as
  \`--initiative <slug>\`, and follows the branch without it.
- START: register this session WITHOUT --session (repeating it is a
  harmless no-op):
  \`sofar event append <slug> --type session_started --source <tool> --payload '{"tool":"<tool>"}'\`
  (<tool> is your agent's name — codex, cursor, opencode; any name works).
  sofar joins the session your hooks already registered, or starts one and
  prints its id, and every append without --session lands in that same
  session — so never invent an id. Each append prints the session it
  landed in; if that is not the id on your "Session:" line, pass
  \`--session <that id>\` on every append from then on (two sessions
  sharing this worktree at once must each pass their own).
- PLAN: a new initiative gets its plan before the first edit, and a plan
  is replanned the same way when phases or tasks change. When the operator
  hands you a roadmap, a spec or a list of steps, their words go in the
  plan's "brief" VERBATIM before you decompose them: tasks are your summary
  and lose words; the brief is what "the next item on the roadmap" means in
  a later session, and a finished task list does not finish the brief. A
  replace that omits "brief" keeps the last one. plan_updated is
  a FULL replace — resend every phase and task, with statuses, each time:
  \`sofar event append <slug> --source <tool> --type plan_updated --payload '{"plan":{"goal":"<goal>","brief":"<roadmap or spec, verbatim>","phases":[{"name":"Phase 1 — <name>","status":"active","tasks":[{"id":"1.1","title":"<task>","status":"pending"}]}]}}'\`
- DURING: log work as it happens with \`sofar event append <slug> --source <tool>\` plus:
  task status:  \`--type task_status_changed --payload '{"id":"<task-id>","status":"pending|active|done|blocked|dropped"}'\`
  phase status: \`--type phase_status_changed --payload '{"phase":"<phase name as in the plan>","status":"active|done"}'\`
  decisions:    \`--type decision_logged --payload '{"chose":"...","over":"...","because":"...","rule":"..."}'\`
  notes:        \`--type note_added --payload '{"text":"..."}'\`
  A decision's "rule" is ONE short imperative every later session must obey.
  Add it when the operator states the choice for the whole project —
  \`sofar status\` shows it to every later session as a standing constraint.
  Omit it for a one-off choice.
  Every other event type, its fields and who writes it: \`sofar event types\`.
  Payload prose is WHY: files, commands, test outcomes and commits are
  captured by hooks and derived, never restated.
  Quotes, apostrophes or newlines in a payload: skip the shell quoting and
  pass it on stdin under a quoted heredoc (\`--payload @<file>\` reads a file):
      sofar event append <slug> --source <tool> --type note_added --payload - <<'EOF'
      {"text":"it's fine to write \\"anything\\" here"}
      EOF
- DURING, for operational facts: a release command, a failure mode and how
  it is diagnosed, a convention every later session needs is NOT a decision.
  Promote it the moment you learn it with \`sofar remember "<fact>"\` (text
  with quotes: \`sofar remember - <<'EOF'\` … \`EOF\`), or it lives only in
  your own context and dies with the session. An outdated fact is replaced,
  never edited: \`sofar remember "<fact>" --supersedes "<slug> M<n>"\`.
- DRIVING: when the operator asks for the work to run under sofar drive
  ("run this in sofar drive"), write back FIRST (the session_ended append
  below) — the run's first session resumes from your next_action — then
  start it with \`sofar drive <slug> --detach\`, adding \`--allow\` for what
  proving a task needs (the test command) and \`--session-timeout\`. Relay
  what it prints: the run id, every warning, how to stop it. When it says
  keep-awake is unset, ask the operator and save the answer with
  \`sofar drive --keep-awake-setting on|off\`. If your shell can run a
  command in the background, run \`sofar drive <slug> --await\` there: it
  prints ONE line when the run stops or its driver dies, and exits — relay
  it (a needs_user stop carries the operator's question). If it cannot,
  tell the operator the run shows in \`sofar status\`, and on each prompt
  where sofar's hooks run. Do not append to that record again while the
  run goes. \`sofar drive <slug> --stop\` ends it. A sandbox with no
  network cannot host a run.
- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append <slug> --type session_ended --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
  A session that skips this abandons its state and the next session starts blind.

Prohibitions:
- Never hand-edit generated projections (plan.md, decisions.md,
  sessions/*) — they are rebuilt from events.jsonl on every append.
- Never edit events.jsonl directly — truth is append-only, via the CLI.
- Corrections are new \`correction\` events referencing the bad event's id
  (then append the corrected event fresh); history is never rewritten.
${PROTOCOL_END}
`

/**
 * linked-context 5.4: LINKS, as in PROTOCOL_BLOCK, with the CLI append that
 * declares the wait. Everything else is V11, kept a byte-exact literal.
 * Superseded by r3-fixes 2.7 below; kept byte-exact so init can replace it.
 */
export const AGENTS_PROTOCOL_BLOCK_V12 = AGENTS_PROTOCOL_BLOCK_V11.replace(
  '- DURING, for operational facts:',
  `- LINKS: name another record's task, decision or memory as \`<slug> <id>\`
  (\`billing 2.3\`, \`billing D4\`, \`billing M2\`) — a bare id means this
  record's. When a task cannot finish until something in another record
  moves, mark it blocked AND declare it, lowercase and qualified:
  \`--type task_status_changed --payload '{"id":"<task-id>","status":"blocked","waits_on":["billing 2.3"]}'\`
  (or the whole \`"billing"\`; with MCP tools, \`waits_on\` on the task
  change). A cite is only offered as worth reading; a declared wait is what
  the Travel block reports as moved or resolved.
- DURING, for operational facts:`,
)

/**
 * r3-fixes 2.7: the CLI dialect teaches the supersession link. Round 3's
 * Codex sessions wrote through this block in 16 of 18 sessions and left 8 of
 * 9 changed decisions unlinked, because its decision template never showed
 * `supersedes`, so each old rule stayed in force beside its replacement.
 * r3-fixes 2.9: BRIEF_BY_REFERENCE; 2.5: LINK_DISPOSITION. Everything else is V12.
 */
export const AGENTS_PROTOCOL_BLOCK_V13 = AGENTS_PROTOCOL_BLOCK_V12.replace(...BRIEF_BY_REFERENCE.agents).replace(
  '  Omit it for a one-off choice.\n',
  `  Omit it for a one-off choice.
  A decision that changes or replaces an earlier one names it, or the old
  one stays in force beside the new: add \`"supersedes":"D<n>"\` (its handle
  as \`sofar status\` shows it), and a "rule" when the old one had a rule.
`,
).replace(...LINK_DISPOSITION.agents)

/**
 * r4-fixes A1 for AGENTS.md (Codex, Cursor): with the record injected by
 * sofar's hooks, the write-back is the fenced block — no start call, no
 * session_started append, no tool. A hookless agent keeps the CLI append.
 */
export const INLINE_WRITEBACK_AGENTS = {
  block: [
    `Without MCP tools, every write is one \`sofar event append\` call:
`,
    `- WRITE-BACK BLOCK: with the record INJECTED, your write-back is the last
  thing in your FINAL reply — ONE fenced \`sofar\` block (BEFORE FINISHING
  shows it) — and sofar's hooks file it under this session: no
  \`sofar_start_session\`, no \`session_started\` append, and no task or
  decision call mid-session. A tool or an append is only for a write a
  concurrent session must see before you finish.
Without MCP tools, every write is one \`sofar event append\` call:
`,
  ],
  finish: [
    `- BEFORE FINISHING (MANDATORY): write back —
  \`sofar event append <slug> --type session_ended --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
`,
    `- BEFORE FINISHING (MANDATORY): write back. With the record INJECTED, end
  your final reply with ONE fenced block; sofar's hooks file it:
  \`\`\`sofar
  {"summary":"<what happened, and why>","next_action":"<single next step>",
   "tasks":[{"task_id":"<id>","status":"done","note":"<evidence>"}],
   "decisions":[{"chose":"…","over":"…","because":"<≤280 chars>","supersedes":"none"}],
   "memories":["<operational fact>"],"notes":["<finding>"]}
  \`\`\`
  Also \`phases\` and \`brief_append\`; a task the plan lacks needs its
  \`title\`; quote the operator by prompt id (\`"quote":"P3"\`). Keep it last and compact; if sofar asks for a repair,
  end your next reply with the corrected block, whole. Without the injected
  record, append it:
  \`sofar event append <slug> --type session_ended --source <tool> --payload '{"summary":"<what happened>","next_action":"<single next step>"}'\`
`,
  ],
} as const

export const AGENTS_PROTOCOL_BLOCK = AGENTS_PROTOCOL_BLOCK_V13.replace(...INLINE_WRITEBACK_AGENTS.block).replace(...INLINE_WRITEBACK_AGENTS.finish)

/** The AGENTS.md block for a write-back mode: 0.34's V13 under SOFAR_WRITEBACK=tool. */
export function agentsProtocolBlock(mode: WritebackMode = writebackMode()): string {
  return mode === 'inline' ? AGENTS_PROTOCOL_BLOCK : AGENTS_PROTOCOL_BLOCK_V13
}

/** AGENTS.md blocks init may refresh in a mode: the ledger, plus the other mode's current block. */
export function shippedAgentsProtocolBlocks(mode: WritebackMode = writebackMode()): readonly string[] {
  return mode === 'inline' ? SHIPPED_AGENTS_PROTOCOL_BLOCKS : [...SHIPPED_AGENTS_PROTOCOL_BLOCKS, AGENTS_PROTOCOL_BLOCK]
}

/** Superseded AGENTS.md blocks, oldest first. */
export const SHIPPED_AGENTS_PROTOCOL_BLOCKS: readonly string[] = [
  AGENTS_PROTOCOL_BLOCK_V1,
  AGENTS_PROTOCOL_BLOCK_V2,
  AGENTS_PROTOCOL_BLOCK_V3,
  AGENTS_PROTOCOL_BLOCK_V4,
  AGENTS_PROTOCOL_BLOCK_V5,
  AGENTS_PROTOCOL_BLOCK_V6,
  AGENTS_PROTOCOL_BLOCK_V7,
  AGENTS_PROTOCOL_BLOCK_V8,
  AGENTS_PROTOCOL_BLOCK_V9,
  AGENTS_PROTOCOL_BLOCK_V10,
  AGENTS_PROTOCOL_BLOCK_V11,
  AGENTS_PROTOCOL_BLOCK_V12,
  AGENTS_PROTOCOL_BLOCK_V13,
]

/**
 * r4-fixes A2 (R4-RESEARCH 1.2 O2, N2 part 1): the AGENTS.md block for a repo
 * whose AGENTS.md readers — Cursor and Codex — all run sofar's hooks AND its
 * MCP server. Codex carries AGENTS.md in the prefix of EVERY call (≈2.3k
 * tokens of the 9.2k-char CLI manual, ×~180 calls a chain), and Cursor pays
 * ~17 input units per always-on token, while a hooked, MCP-wired session
 * needs three clauses, the injected record and one write-back. The CLI loop
 * moves behind `sofar help write` and the `sofar-write` skill, one load away.
 *
 * Every write-back field stays reachable (the static check in
 * test/host-payloads.test.ts): the block names each one, because Codex's
 * `enabled_tools` keeps only sofar_end_session, whose `decisions` items are
 * shaped by sofar_log_decision's schema it no longer lists.
 *
 * An unwired reader — no hooks or no MCP — keeps AGENTS_PROTOCOL_BLOCK, the
 * whole CLI loop, as does every host under `SOFAR_PAYLOAD=v034`.
 */
export const AGENTS_THIN_PROTOCOL_BLOCK = `${PROTOCOL_START}
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under \`.sofar/\`: ALL work
state goes there, never in tool memory, scratch files or notes. Work that
matches no initiative needs \`sofar new <slug>\` first. The current git
branch's binding (\`.sofar/bindings.json\`) picks the record.

- INJECTED: sofar's hooks loaded the record — the "# Sofar status" block
  with a "Session:" line. Orient from it; do not re-read it with
  \`sofar status\` or \`.sofar/\` files. \`sofar show D<n>\` prints one entry.
- WRITE BACK ONCE, at the end, with \`sofar_end_session\`: \`session_id\`
  (the Session line's), \`summary\`, \`next_action\`, and this session's
  \`tasks\` (with \`title\` to add one), \`phases\`, \`memories\` (facts every
  later session needs), \`notes\`, \`brief_append\` and \`decisions\`, each
  {chose, over, because} plus, when it binds every later session, a \`rule\`
  in the operator's words with their \`quote\`, \`supersedes\` ("D<n>" or
  "none"), and a \`guard\`, \`check\`, \`until\` or \`answers\`. Prose is WHY. It is
  MANDATORY: where sofar's Stop hook runs it blocks a session without it,
  and where it cannot (headless Cursor) the next session starts blind.
- No \`sofar_*\` tools? \`sofar help write\` (the \`sofar-write\` skill) is
  the same loop on the CLI.
- Never hand-edit \`.sofar/\` files: corrections are new events.
${PROTOCOL_END}
`

/**
 * The thin block under the in-band write-back (r4-fixes A1 on A2's block):
 * a hooked, MCP-wired reader is exactly the session whose hooks file a
 * ```sofar block, so the write-back clause teaches the block first and keeps
 * sofar_end_session as the other way. AGENTS_THIN_PROTOCOL_BLOCK is what
 * SOFAR_WRITEBACK=tool installs.
 */
export const AGENTS_THIN_PROTOCOL_BLOCK_INLINE = AGENTS_THIN_PROTOCOL_BLOCK.replace(
  `- WRITE BACK ONCE, at the end, with \`sofar_end_session\`: \`session_id\`
  (the Session line's), \`summary\`, \`next_action\`, and this session's`,
  `- WRITE BACK ONCE: end your final reply with ONE fenced \`sofar\` JSON
  block — sofar's hooks file it — or call \`sofar_end_session\` with the
  Session line's \`session_id\`. It holds \`summary\`, \`next_action\`,
  and this session's`,
).replace(
  `MANDATORY: where sofar's Stop hook runs it blocks a session without it,
  and where it cannot (headless Cursor) the next session starts blind.`,
  `MANDATORY: sofar's Stop hook blocks a session without it (headless
  Cursor: sessionEnd files the block), and without it the next session
  starts blind.`,
)

/** Every AGENTS.md block of either mode, thin or full, that init may replace. */
const AGENTS_CURRENT_BLOCKS: readonly string[] = [
  AGENTS_PROTOCOL_BLOCK,
  AGENTS_THIN_PROTOCOL_BLOCK,
  AGENTS_THIN_PROTOCOL_BLOCK_INLINE,
]


/**
 * The CLI write grammar (r4-fixes A2) — what `sofar help write` prints and the
 * `sofar-write` skill holds: AGENTS_PROTOCOL_BLOCK's CLI loop and
 * prohibitions, cut from the block itself so the two can never drift.
 */
export const WRITE_GRAMMAR = ((): string => {
  const loop = AGENTS_PROTOCOL_BLOCK.indexOf('Session loop on the CLI:')
  const end = AGENTS_PROTOCOL_BLOCK.indexOf(PROTOCOL_END)
  return [
    '# Writing to the sofar record from the shell (`sofar help write`)',
    '',
    "Every write is one `sofar event append` call. A session with sofar's MCP",
    'tools writes back with ONE `sofar_end_session` call instead.',
    '',
    AGENTS_PROTOCOL_BLOCK.slice(loop, end).trimEnd(),
    '',
  ].join('\n')
})()

/** The skill's name, and where each host reads it (Claude Code: .claude/skills/; Codex and Cursor: .agents/skills/). */
export const WRITE_SKILL_NAME = 'sofar-write'
export const WRITE_SKILL_PATHS = {
  claude: `.claude/skills/${WRITE_SKILL_NAME}/SKILL.md`,
  agents: `.agents/skills/${WRITE_SKILL_NAME}/SKILL.md`,
} as const

/** The `sofar-write` skill: only its frontmatter rides every request; the grammar loads on use. */
export const WRITE_SKILL = `---
name: ${WRITE_SKILL_NAME}
description: The sofar record's CLI write grammar (sofar event append) — plan, task and phase status, decisions and rules, notes, memories, the write-back — for a session without sofar_* tools.
---

${WRITE_GRAMMAR}`

/** Superseded `sofar-write` skills, oldest first — APPEND only, as the protocol ledgers. */
export const SHIPPED_WRITE_SKILLS: readonly string[] = []

// REPO_MD_STUB moved to ./shared (ui-free) so event.ts can import it without
// transitively reaching cli/ui through this module; re-exported here for the
// existing importers (init is where the stub is written to disk).
export { REPO_MD_STUB } from './shared'

/**
 * Union-merge attribute for committed event logs (team-readiness T2):
 * two branches appending to the same events.jsonl must merge without
 * conflicts. git's union driver keeps both sides' lines — safe here and
 * ONLY here because the log is append-only and the fold replays in ulid
 * id order (D-sync-1), so line order carries no meaning.
 */
export const GITATTRIBUTES_LINE = '.sofar/**/events.jsonl merge=union'

/**
 * The generated projections (r3-fixes 2.1): a pure function of events.jsonl,
 * re-rendered on the next append — SessionStart's registration does it — so
 * a merge of them is meaningless and must never stop one. Union keeps the
 * merge clean; `linguist-generated` folds them in GitHub diffs. In round 3,
 * every rep's S18 merge left 6 of them conflicted for the agent to resolve.
 * bindings.json is not here: union would break its JSON.
 */
export const GITATTRIBUTES_PROJECTION_LINES: readonly string[] = [
  '.sofar/**/plan.md merge=union linguist-generated',
  '.sofar/**/decisions.md merge=union linguist-generated',
  '.sofar/**/memory.md merge=union linguist-generated',
  '.sofar/**/sessions/*.md merge=union linguist-generated',
  // The index-and-shard layout's files (memory-lead D43).
  '.sofar/**/brief.md merge=union linguist-generated',
  '.sofar/**/decisions/*.md merge=union linguist-generated',
  '.sofar/**/memory/*.md merge=union linguist-generated',
  '.sofar/**/phases/*.md merge=union linguist-generated',
]

/** Every line init owns in .gitattributes, in the order it writes them. */
export const GITATTRIBUTES_LINES: readonly string[] = [GITATTRIBUTES_LINE, ...GITATTRIBUTES_PROJECTION_LINES]

/**
 * Where the hook shims live, and the command prefix every host's config runs
 * them by (r1-fixes 7.1, D36). Claude Code's directory whenever Claude Code is
 * wired, so Cursor's entries stay byte-identical to settings.json's and fire
 * once (D34). A repo without Claude Code keeps them under Cursor's own
 * directory, in a `sofar/` subdirectory so a user's `.cursor/hooks/stop.sh`
 * is never overwritten.
 */
export const SHIM_HOMES = {
  claude: { dir: '.claude/hooks', prefix: '$CLAUDE_PROJECT_DIR/.claude/hooks/' },
  cursor: { dir: '.cursor/hooks/sofar', prefix: '$CURSOR_PROJECT_DIR/.cursor/hooks/sofar/' },
} as const
export type ShimHome = keyof typeof SHIM_HOMES

/**
 * Seconds between statusline re-renders. Claude Code re-runs a statusLine
 * command only on session start, a new assistant message, compact, and mode
 * toggles, so an idle session shows a frozen line — the staleness is the
 * host's render cadence, not a stale fold (`sofar statusline` folds in
 * ~40 ms). `refreshInterval` is the host's own remedy, so the installed
 * entry ships it instead of leaving every user to discover the gap.
 */
export const STATUSLINE_REFRESH_SECONDS = 10

/**
 * The settings.json statusLine entry `--statusline` installs (D4 informed
 * re-test, init-statusline D1). Merged ONLY when the key is absent — an
 * existing statusLine, whatever its value, is the user's and wins.
 *
 * The native core renders it with no node in front (felt-latency L5b):
 * `sofar-core` on PATH is the binary wherever the install script ran, and
 * exits 64 before reading stdin once a day, when the update check is due, so
 * `sofar statusline` renders and makes the claim. Anywhere else `sofar-core`
 * is a node script that runs the `sofar` stub, or is missing and the
 * fallback runs it.
 */
export const STATUSLINE_SETTINGS_ENTRY = {
  type: 'command',
  command: 'sofar-core statusline || sofar statusline',
  refreshInterval: STATUSLINE_REFRESH_SECONDS,
} as const

/**
 * Commands an entry sofar installed may carry: the current one, and the
 * node-routed `sofar statusline` every install before felt-latency L5b wrote.
 * An existing entry is never rewritten (init-statusline D1), so the legacy
 * one stays ours to recognize and to remove.
 */
const STATUSLINE_OWN_COMMANDS: ReadonlySet<unknown> = new Set([STATUSLINE_SETTINGS_ENTRY.command, 'sofar statusline'])

/**
 * Keys that may appear on our entry without it ceasing to be ours. Identity
 * is type + command, NOT byte equality: `refreshInterval` is render cadence
 * the user is meant to tune, and an entry installed before it shipped has
 * only two keys. Neither may make `--uninstall` call our own line foreign
 * and refuse to remove it.
 */
const STATUSLINE_OWN_KEYS = new Set(['type', 'command', 'refreshInterval'])

/** Is this settings.statusLine value the one --statusline installs? */
export function isSofarStatusline(v: unknown): boolean {
  return (
    isObj(v) &&
    v.type === STATUSLINE_SETTINGS_ENTRY.type &&
    STATUSLINE_OWN_COMMANDS.has(v.command) &&
    Object.keys(v).every((k) => STATUSLINE_OWN_KEYS.has(k))
  )
}

export interface InitOptions {
  /** Wire `sofar statusline` as the project statusLine (merged only when absent). */
  statusline?: boolean
  /**
   * Home directory override for the personal-settings check behind the
   * statusline hint. Tests only — production always reads os.homedir().
   * Without it the hint's suppression would depend on the machine running
   * the suite, which is exactly the non-hermeticity it exists to avoid.
   */
  home?: string
  /**
   * The agents to set up (r1-fixes 7.1, D36); every agent when absent, for
   * library callers — the CLI always resolves them (runInitCommand, r4-fixes
   * R12). Only the picked agents' files are written — .sofar/, .gitattributes
   * and the git hook are shared and always installed.
   */
  agents?: readonly AgentId[]
  /**
   * Prompt capture for this clone (r3-fixes 2.9, D6): false writes the
   * per-clone off marker, true removes it, absent leaves it as it is — a plain
   * re-run never turns capture back on behind the operator's back.
   */
  promptCapture?: boolean
  /**
   * Who is running this init, for the wiring journal (r4-fixes R12). The CLI
   * always passes it; a run without it journals nothing.
   */
  journal?: InitJournalContext
  /**
   * Wired agents this run leaves as they are, for want of a recorded choice
   * (r4-fixes A11) — named in the report and the journal line.
   */
  skipped?: readonly AgentId[]
  /**
   * The tools Codex lists from sofar's server (r4-fixes A2): a list for
   * `enabled_tools`, null for every tool (0.34's table). Absent: only
   * sofar_end_session, or every tool under `SOFAR_PAYLOAD=v034`.
   */
  codexTools?: readonly string[] | null
  /** The environment init reads `SOFAR_PAYLOAD` from — tests only. */
  env?: Readonly<Record<string, string | undefined>>
}

export interface InitJournalContext {
  argv: readonly string[]
  cwd: string
  tty: boolean
  selection: WiringSelection
  /** State-dir environment override — tests only. */
  env?: StateEnv
  /** Clock override — tests only. */
  now?: () => string
}

export type StatuslineInstall =
  /** The key was absent and now holds sofar's entry. */
  | { status: 'wired'; path: string }
  /** Already exactly sofar's entry — nothing to do. */
  | { status: 'already'; path: string }
  /** Some OTHER statusLine is configured; it was left alone. */
  | { status: 'kept'; path: string; existing: unknown }

export type StatuslineUninstall =
  /** sofar's entry was there and is now gone — the host's default returns. */
  | { status: 'removed'; path: string }
  /** No statusLine at all at this scope. */
  | { status: 'absent'; path: string }
  /** Someone else's statusLine — left alone, as always. */
  | { status: 'foreign'; path: string; existing: unknown }

/** Scope for the statusLine install/uninstall pair. */
export interface StatuslineScope {
  /** Target ~/.claude/settings.json (all repos) instead of the project's. */
  user?: boolean
  /** Home directory override — tests only; defaults to os.homedir(). */
  home?: string
}

/** The personal settings file Claude Code reads for every project. */
export function userSettingsPath(home: string = homedir()): string {
  return join(home, '.claude', 'settings.json')
}

function statuslineTarget(rootDir: string, scope: StatuslineScope): string {
  return scope.user === true
    ? userSettingsPath(scope.home)
    : join(rootDir, '.claude', 'settings.json')
}

/**
 * Is sofar's statusLine already wired at the USER scope? Read-only and
 * best-effort — a missing, unreadable or unparseable personal settings file
 * answers false rather than throwing. init calls this to decide whether the
 * "not wired" hint is true, and a broken personal file must never abort an
 * unrelated `sofar init`.
 */
export function userStatuslineWired(home?: string): boolean {
  try {
    const path = userSettingsPath(home)
    if (!existsSync(path)) return false
    const decoded: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return isObj(decoded) && isSofarStatusline(decoded.statusLine)
  } catch {
    return false
  }
}

/**
 * The allow rule for sofar's own MCP tools (felt-latency L7, D8). In auto
 * mode Claude Code checks every call no rule allows, and that check was
 * sofar's MCP write tail: add_note p50 1.58 s, p99 40.8 s, against 0.03 s
 * when allowed. The tools only append to `.sofar/`. The rule goes ONLY in the
 * per-user `.claude/settings.local.json` (D8), and only when git ignores that
 * file, so it can never be committed for a teammate.
 */
export const MCP_ALLOW_RULE = 'mcp__sofar'
export const SETTINGS_LOCAL = '.claude/settings.local.json'

function gitIgnores(rootDir: string, rel: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', rel], { cwd: rootDir, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function mergeMcpAllow(rootDir: string, report: string[]): void {
  const path = join(rootDir, SETTINGS_LOCAL)
  if (!gitIgnores(rootDir, SETTINGS_LOCAL)) return // a file git would commit is not per-user
  let settings: Obj
  try {
    settings = readJSONObject(path, SETTINGS_LOCAL)
  } catch {
    report.push(`skipped ${SETTINGS_LOCAL} (not a JSON object)`)
    return
  }
  if (settings.permissions !== undefined && !isObj(settings.permissions)) {
    report.push(`skipped ${SETTINGS_LOCAL} (non-object "permissions")`)
    return
  }
  const permissions: Obj = isObj(settings.permissions) ? settings.permissions : {}
  if (permissions.allow !== undefined && !Array.isArray(permissions.allow)) {
    report.push(`skipped ${SETTINGS_LOCAL} (non-array "permissions.allow")`)
    return
  }
  const allow: unknown[] = Array.isArray(permissions.allow) ? permissions.allow : []
  if (allow.includes(MCP_ALLOW_RULE)) {
    report.push(`unchanged ${SETTINGS_LOCAL}`)
    return
  }
  permissions.allow = [...allow, MCP_ALLOW_RULE]
  settings.permissions = permissions
  report.push(`${writeIfChanged(path, stableJSON(rootDir, path, settings))} ${SETTINGS_LOCAL} (sofar's MCP tools allowed)`)
}

/**
 * Install ONLY the statusLine entry into <root>/.claude/settings.json
 * (felt-cost D14) — no hooks, no .sofar/, no CLAUDE.md block.
 *
 * `sofar init --statusline` wires the same key, but init is the whole
 * ceremony: it makes a repo sofar-TRACKED. The statusline is read-side and
 * degrades to model/dir/branch/ctx/cache in a repo with no record at all,
 * so wanting the line is not wanting the tracking, and a user who only
 * wants the line should not have to accept five hooks to get it.
 *
 * Same merge law as init (init-statusline D1): an existing statusLine —
 * ours, customized, or someone else's entirely — is the user's and wins.
 * Only the settings file is touched; .claude/ is created if missing.
 */
export function installStatusline(
  rootDir: string,
  scope: StatuslineScope = {},
): StatuslineInstall {
  const path = statuslineTarget(rootDir, scope)
  const settings = readJSONObject(path, path)

  if (settings.statusLine !== undefined) {
    return isSofarStatusline(settings.statusLine)
      ? { status: 'already', path }
      : { status: 'kept', path, existing: settings.statusLine }
  }

  settings.statusLine = STATUSLINE_SETTINGS_ENTRY
  guardIn(rootDir, path)
  ensureDir(dirname(path), rootDir)
  writeFileSync(path, stableJSON(rootDir, path, settings))
  return { status: 'wired', path }
}

/**
 * Remove sofar's statusLine, restoring whatever the host tool renders on
 * its own (felt-cost D15). The exact inverse of installStatusline, and it
 * honours the same theirs-wins law from the other side: an entry that is
 * not byte-for-byte ours is someone else's and is never deleted.
 *
 * Only the statusLine key is touched — every other setting, and the file
 * itself, survives even if this empties it to `{}`. Removing a line is not
 * a reason to delete a user's config file.
 */
export function uninstallStatusline(
  rootDir: string,
  scope: StatuslineScope = {},
): StatuslineUninstall {
  const path = statuslineTarget(rootDir, scope)
  if (!existsSync(path)) return { status: 'absent', path }
  const settings = readJSONObject(path, path)

  if (settings.statusLine === undefined) return { status: 'absent', path }
  if (!isSofarStatusline(settings.statusLine)) {
    return { status: 'foreign', path, existing: settings.statusLine }
  }

  delete settings.statusLine
  guardIn(rootDir, path)
  writeFileSync(path, stableJSON(rootDir, path, settings))
  return { status: 'removed', path }
}

interface ShimSpec {
  file: string
  event: 'SessionStart' | 'UserPromptSubmit' | 'PreToolUse' | 'PostToolUse' | 'PostToolBatch' | 'PostToolUseFailure' | 'Stop' | 'SessionEnd'
  /** The `sofar event` subcommand the shim runs. */
  hook: HookName
  matcher?: string
  text: string
  /**
   * Claude Code ONLY (drive-visibility 3.7): the rewake hook is wired with
   * `asyncRewake`, which is Claude Code's own field — Cursor and Codex have
   * no equivalent, so they never receive this shim or its entry.
   */
  claudeOnly?: true
  /**
   * The matcher when `SOFAR_READ_NOTICES=on` at init (invisible-layer 1.4,
   * D1): reads reach the hook only when a notice can come of them.
   */
  readMatcher?: string
  /**
   * Extra keys on the settings.json entry's hook object, Claude Code's schema.
   * `async` runs a hook that answers nothing in the background, off the turn
   * (invisible-layer 1.2); re-init adds a missing key to an entry of ours.
   */
  entry?: { asyncRewake?: true; async?: true; timeout?: number }
}

/** The matcher a shim is wired with this run (invisible-layer 1.4, D1). */
export function shimMatcher(shim: ShimSpec, env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  return shim.readMatcher !== undefined && readNoticesEnabled(env) ? shim.readMatcher : shim.matcher
}

/**
 * The shims a host receives: Claude Code gets all of them, every other host
 * gets the rest (3.7). Codex asks by name rather than by shim home, since its
 * shims live in their own directory whichever other agents are wired.
 */
export function shimsFor(host: ShimHome | 'codex'): readonly ShimSpec[] {
  return host === 'claude' ? SHIMS : SHIMS.filter((shim) => shim.claudeOnly !== true)
}

/** Order here is the order entries land in settings.json. */
export const SHIMS: readonly ShimSpec[] = [
  { file: 'session-start.sh', event: 'SessionStart', hook: 'session-start', text: sessionStartShim },
  { file: 'user-prompt-submit.sh', event: 'UserPromptSubmit', hook: 'user-prompt', text: userPromptSubmitShim },
  // The raw-read rewrite (memory-lead 4.3 part C, D39): shell reads only; and
  // a subagent's write-back, refused (r4-fixes H17), under any server name.
  { file: 'pre-tool-use.sh', event: 'PreToolUse', hook: 'pre-tool', matcher: 'Bash|mcp__.*__sofar_end_session', text: preToolUseShim },
  {
    file: 'post-tool-use.sh',
    event: 'PostToolUse',
    hook: 'post-tool',
    // Writes and commands only: a read surfaces nothing by default, so a Read
    // or Grep spawns no hook (invisible-layer 1.4, D1). SOFAR_READ_NOTICES=on
    // at init routes them here again (memory-lead 2.1, D6).
    matcher: 'Edit|Write|MultiEdit|Bash',
    readMatcher: 'Edit|Write|MultiEdit|Bash|Read|Grep',
    text: postToolUseShim,
  },
  {
    file: 'drive-await.sh',
    event: 'PostToolUse',
    hook: 'drive-await',
    // Bash alone: the only call that can start a run is a shell command, and
    // the handler exits at once for any that did not (3.7).
    matcher: 'Bash',
    text: driveAwaitShim,
    claudeOnly: true,
    // asyncRewake runs it in the background and wakes the model on exit 2.
    // The timeout is explicit because the DEFAULT is 600 s and a hook killed
    // at its timeout wakes nobody; the watch stops itself before this (D-3.5).
    entry: { asyncRewake: true, timeout: AWAIT_HOOK_TIMEOUT_SEC },
  },
  {
    // One surfacing block per parallel batch (r4-fixes A4): Claude Code's own
    // event, so Cursor and Codex never receive the shim or its entry.
    file: 'post-tool-batch.sh',
    event: 'PostToolBatch',
    hook: 'post-tool-batch',
    text: postToolBatchShim,
    claudeOnly: true,
  },
  {
    file: 'post-tool-use-failure.sh',
    event: 'PostToolUseFailure',
    hook: 'post-tool-failure',
    matcher: 'Edit|Write|MultiEdit|Bash',
    text: postToolUseFailureShim,
    // Capture only, it answers nothing: run off the turn (invisible-layer 1.2).
    entry: { async: true },
  },
  { file: 'stop.sh', event: 'Stop', hook: 'stop', text: stopShim },
  { file: 'session-end.sh', event: 'SessionEnd', hook: 'session-end', text: sessionEndShim },
]

/**
 * Codex's hooks (agents-parity 2.1, D5). Codex keeps its own shims in its own
 * directory whichever other agents are wired: it imports no Claude hook at
 * runtime, so there is nothing to dedupe against, and a Codex-only project
 * carries no other agent's files. The `sofar/` subdirectory keeps a user's
 * `.codex/hooks/stop.sh` safe.
 */
export const CODEX_SHIM_DIR = '.codex/hooks/sofar'

/**
 * What each Codex event's .codex/hooks.json entry carries besides its command.
 * Events absent here have no Codex hook: Codex has no PostToolUseFailure, and
 * its PostToolUse fires after a failing Bash command as well.
 *
 * - `Bash|apply_patch` are the tool names Codex reports for shell and edits.
 * - `additionalContextLimit: 0` passes the whole digest to the model. Codex
 *   otherwise spills context over ~2,500 tokens to a file and shows a preview.
 * - `timeout: 3` is SessionEnd's ceiling; its default of 1 s is tight for a
 *   fold and an append.
 *
 * D5: every byte of an entry is trust-hashed, so change the shim, not these.
 */
export const CODEX_HOOKS: Readonly<
  Partial<Record<ShimSpec['event'], { matcher?: string; timeout?: number; additionalContextLimit?: number }>>
> = {
  SessionStart: { additionalContextLimit: 0 },
  UserPromptSubmit: {},
  // memory-lead D39 supersedes agents-parity D5 for this entry alone.
  PreToolUse: { matcher: 'Bash' },
  PostToolUse: { matcher: 'Bash|apply_patch' },
  Stop: {},
  SessionEnd: { timeout: 3 },
}

/**
 * A Codex shim. Codex's payload names no host and its hooks run in the session
 * cwd, which can be a subdirectory, so the shim names both: the host, and the
 * repo root three directories above the shim itself.
 */
function codexShim(shim: ShimSpec): string {
  const argv = `event ${shim.hook} --host codex --root "$root"`
  return [
    '#!/bin/sh',
    `# sofar ${shim.event} shim for Codex — no logic here (BD4); the CLI owns behavior.`,
    '# Codex names no host on stdin and runs hooks in the session cwd, so this',
    '# names both: the host, and the repo root above .codex/hooks/sofar/ (agents-parity D5).',
    '# The native core this user activated goes first (r4-fixes A12); its exit 64,',
    '# "not a shape I own", leaves stdin unread for the CLI, told not to try it again.',
    'root="$(dirname "$0")/../../.."',
    'core=',
    'if [ -z "${SOFAR_CORE+set}" ]; then',
    '  if [ "${OS-}" = Windows_NT ]; then',
    '    read -r core 2>/dev/null <"${LOCALAPPDATA-}/sofar/core/current.txt"',
    '  else',
    '    case "${XDG_DATA_HOME-}" in /*) core="$XDG_DATA_HOME" ;; *) core="${HOME-}/.local/share" ;; esac',
    '    core="$core/sofar/core/current/sofar-core"',
    '  fi',
    '  [ -x "$core" ] || core=',
    'fi',
    'if [ -n "$core" ]; then',
    `  SOFAR_CORE_DISPATCHED=1 "$core" ${argv}`,
    '  rc=$?',
    '  [ "$rc" = 64 ] || exit "$rc"',
    `  SOFAR_CORE=0 exec sofar ${argv}`,
    'fi',
    `exec sofar ${argv}`,
    '',
  ].join('\n')
}

export const CODEX_SHIMS: readonly ShimSpec[] = shimsFor('codex')
  .filter((shim) => CODEX_HOOKS[shim.event] !== undefined)
  .map((shim) => ({ ...shim, text: codexShim(shim) }))

/**
 * The command .codex/hooks.json runs a shim by: from the git root, the form
 * Codex's docs advise, since a session started in a subdirectory would miss a
 * relative path.
 */
export function codexHookCommand(file: string): string {
  return `"$(git rev-parse --show-toplevel)/${CODEX_SHIM_DIR}/${file}"`
}

export function hookCommand(file: string, home: ShimHome = 'claude'): string {
  return `${SHIM_HOMES[home].prefix}${file}`
}

/** Does any hook config in this repo run a shim from this home? */
function runsShimFrom(text: string, home: ShimHome): boolean {
  return SHIMS.some((shim) => text.includes(`${SHIM_HOMES[home].dir}/${shim.file}`))
}

function readText(path: string): string {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : ''
  } catch {
    return ''
  }
}

function mcpRegistersSofar(path: string): boolean {
  try {
    const config: unknown = JSON.parse(readText(path))
    return isObj(config) && isObj(config.mcpServers) && 'sofar' in config.mcpServers
  } catch {
    return false
  }
}

/**
 * The agents this repo is already wired for, read from the files themselves
 * (D36: no stored selection to drift from them). Any one of an agent's own
 * files counts, so doctor can name what a partial install is missing.
 * AGENTS.md is shared with Cursor, so it no longer stands for Codex now that
 * Codex owns .codex/hooks.json (agents-parity 2.1) and .codex/config.toml's
 * sofar server (2.2). A user-level registration is the machine's, not this
 * repo's, so it does not count.
 */
export function wiredAgents(rootDir: string): AgentId[] {
  const settings = readText(join(rootDir, '.claude', 'settings.json'))
  const cursorHooks = readText(join(rootDir, '.cursor', 'hooks.json'))
  const codexHooks = readText(join(rootDir, '.codex', 'hooks.json'))
  const wired: Record<AgentId, boolean> = {
    'claude-code':
      runsShimFrom(settings, 'claude') ||
      mcpRegistersSofar(join(rootDir, '.mcp.json')) ||
      readText(join(rootDir, 'CLAUDE.md')).includes(PROTOCOL_START),
    cursor:
      runsShimFrom(cursorHooks, 'claude') ||
      runsShimFrom(cursorHooks, 'cursor') ||
      mcpRegistersSofar(join(rootDir, '.cursor', 'mcp.json')),
    codex:
      CODEX_SHIMS.some((shim) => codexHooks.includes(`${CODEX_SHIM_DIR}/${shim.file}`)) ||
      codexConfigRegistersSofar(join(rootDir, CODEX_CONFIG)),
  }
  return AGENTS.filter((id) => wired[id])
}

/**
 * r4-fixes A2: does every AGENTS.md reader wired here — Cursor, Codex — run
 * sofar's hooks AND reach its MCP server? Only then does AGENTS.md shrink to
 * AGENTS_THIN_PROTOCOL_BLOCK; a reader missing either half needs the CLI loop
 * in front of it. False when no reader is wired. Codex's server may be the
 * user's own registration (D7), which reaches every project on the machine.
 */
export function agentsReadersWired(rootDir: string, home?: string): boolean {
  const readers = wiredAgents(rootDir).filter((agent) => agent === 'cursor' || agent === 'codex')
  if (readers.length === 0) return false
  return readers.every((agent) => {
    if (agent === 'cursor') {
      const hooks = readText(join(rootDir, '.cursor', 'hooks.json'))
      return (runsShimFrom(hooks, 'claude') || runsShimFrom(hooks, 'cursor')) && mcpRegistersSofar(join(rootDir, '.cursor', 'mcp.json'))
    }
    const hooks = readText(join(rootDir, '.codex', 'hooks.json'))
    return (
      CODEX_SHIMS.some((shim) => hooks.includes(`${CODEX_SHIM_DIR}/${shim.file}`)) &&
      (codexConfigRegistersSofar(join(rootDir, CODEX_CONFIG)) || codexConfigRegistersSofar(codexUserConfigPath(home)))
    )
  })
}

/** The AGENTS.md block this repo should carry, and the blocks it may replace (r4-fixes A2). Shared by init and doctor. */
export function agentsBlockFor(
  rootDir: string,
  home?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { template: string; shipped: readonly string[]; thin: boolean } {
  const thin = !payloadV034(env) && agentsReadersWired(rootDir, home)
  const mode = writebackMode(env as NodeJS.ProcessEnv)
  // Each mode's thin or full block (A1 × A2); the rest of every current block,
  // in either mode, is a predecessor, so switching mode or wiring refreshes.
  const template = thin
    ? mode === 'inline'
      ? AGENTS_THIN_PROTOCOL_BLOCK_INLINE
      : AGENTS_THIN_PROTOCOL_BLOCK
    : agentsProtocolBlock(mode)
  const shipped = [...SHIPPED_AGENTS_PROTOCOL_BLOCKS, ...AGENTS_CURRENT_BLOCKS.filter((b) => b !== template)]
  return { template, shipped, thin }
}

/**
 * Where the shared Claude Code and Cursor shims live for this set of agents:
 * Claude Code's directory when Claude Code is among them or any hook config
 * here already runs a shim from it, Cursor's otherwise. Codex's shims are its
 * own (CODEX_SHIM_DIR, D5) and never move.
 */
export function shimHomeFor(rootDir: string, agents: ReadonlySet<AgentId>): ShimHome {
  if (agents.has('claude-code')) return 'claude'
  for (const config of [join('.claude', 'settings.json'), join('.cursor', 'hooks.json')]) {
    if (runsShimFrom(readText(join(rootDir, config)), 'claude')) return 'claude'
  }
  // A Cursor repo keeps its own shims when a run picks neither Claude Code nor
  // Cursor (`--agents codex`): falling through to Claude Code's directory
  // would create .claude/ and move Cursor onto it unasked (r4-fixes R12).
  if (runsShimFrom(readText(join(rootDir, '.cursor', 'hooks.json')), 'cursor')) return 'cursor'
  return agents.has('cursor') ? 'cursor' : 'claude'
}

// ---------------------------------------------------------------------------
// Small file primitives — every mutation reports created/updated/unchanged.
// ---------------------------------------------------------------------------

type Change = 'created' | 'updated' | 'unchanged'

class InitAbort extends Error {}

/**
 * The files this init run has written or removed, for the wiring journal
 * (r4-fixes R12); null outside a run. Every write and removal below goes
 * through put/drop, so the journal cannot miss one.
 */
let runWrites: WiringFile[] | null = null

/** The clone this init run writes into; null outside a run (security-audit SA-05/06). */
let runRoot: string | null = null

/**
 * Refuse a write into `root` whose path leaves it through a symlink — a
 * committed `.claude` linked to `~/.claude`, a settings file linked to a shell
 * rc. Targets outside `root` (the user-global files sofar picks itself) are
 * not checked here.
 */
function guardIn(root: string | null, path: string): void {
  if (root === null) return
  const rel = relative(resolve(root), resolve(path))
  if (rel.startsWith('..') || isAbsolute(rel)) return
  assertContained(root, path)
}

/** mkdir -p, after the containment check: a recursive mkdir through an escaping link creates directories where it points. */
function ensureDir(dir: string, root: string | null = runRoot): void {
  guardIn(root, dir)
  mkdirSync(dir, { recursive: true })
}

function put(path: string, content: string): void {
  // r4-fixes A11: a write that brings a file into being is marked, so
  // `uninit --agent` may delete it again when reversing leaves it empty.
  guardIn(runRoot, path)
  const created = runWrites !== null && !existsSync(path)
  writeFileSync(path, content, 'utf8')
  runWrites?.push({ path, op: 'write', sha256: sha256Hex(content), ...(created ? { created: true as const } : {}) })
}

function drop(path: string): void {
  unlinkSync(path)
  runWrites?.push({ path, op: 'remove' })
}

function writeIfChanged(path: string, content: string): Change {
  if (existsSync(path)) {
    if (readFileSync(path, 'utf8') === content) return 'unchanged'
    put(path, content)
    return 'updated'
  }
  put(path, content)
  return 'created'
}

function createIfMissing(path: string, content: string): Change {
  if (existsSync(path)) return 'unchanged'
  put(path, content)
  return 'created'
}

type Obj = Record<string, unknown>

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Parse a user-owned JSON object file; refuse to proceed on anything odd. */
function readJSONObject(path: string, label: string): Obj {
  if (!existsSync(path)) return {}
  let decoded: unknown
  try {
    decoded = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    throw new InitAbort(
      `${label} is not valid JSON — refusing to modify it. Fix or remove it, then re-run sofar init. (${err instanceof Error ? err.message : String(err)})`,
    )
  }
  if (!isObj(decoded)) {
    throw new InitAbort(`${label} must contain a JSON object — refusing to modify it.`)
  }
  return decoded
}

/**
 * JSON in the host formatter's shape for a file under rootDir (r1-fixes D7),
 * the plain 2-space form when no formatter is configured; a file outside the
 * repo — the personal ~/.claude/settings.json — is nobody's formatter's
 * business and always takes the plain form.
 */
function stableJSON(rootDir: string, path: string, value: unknown): string {
  const rel = relative(rootDir, path)
  const inside = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  if (!inside) return `${JSON.stringify(value, null, 2)}\n`
  return hostShapedJSON(rootDir, rel.split('\\').join('/'), value)
}

// ---------------------------------------------------------------------------
// Steps.
// ---------------------------------------------------------------------------

function initSofarDir(rootDir: string, report: string[]): void {
  const sofarDir = join(rootDir, '.sofar')
  ensureDir(join(sofarDir, 'initiatives'))
  // repo.md is HAND-WRITTEN (SPEC §Record layout) — create only, never touch.
  report.push(`${createIfMissing(join(sofarDir, 'repo.md'), REPO_MD_STUB)} .sofar/repo.md`)
  report.push(
    `${createIfMissing(join(sofarDir, 'bindings.json'), '{}\n')} .sofar/bindings.json`,
  )
}

/**
 * Merge the union-merge rules into .gitattributes — never clobber: user
 * content is byte-preserved, missing rules are appended. Any existing line
 * already targeting one of our patterns wins over ours for that pattern (the
 * .mcp.json precedent: a customized entry is the user's, theirs stays).
 */
function ensureGitattributes(rootDir: string, report: string[]): void {
  const path = join(rootDir, '.gitattributes')
  if (!existsSync(path)) {
    put(path, `${GITATTRIBUTES_LINES.join('\n')}\n`)
    report.push('created .gitattributes (union merge for event logs and projections)')
    return
  }
  const content = readFileSync(path, 'utf8')
  const patterns = new Set(content.split(/\r?\n/).map((line) => line.trim().split(/\s+/)[0]))
  const missing = GITATTRIBUTES_LINES.filter((line) => !patterns.has(line.split(' ')[0]))
  if (missing.length === 0) {
    report.push('unchanged .gitattributes (sofar rules present)')
    return
  }
  const separator = content.endsWith('\n') || content.length === 0 ? '' : '\n'
  put(path, `${content}${separator}${missing.join('\n')}\n`)
  report.push(`updated .gitattributes (union merge for ${missing.length} sofar path(s) appended)`)
}

/**
 * Install the prepare-commit-msg git hook (D5) — NEVER clobbering.
 *
 * Unlike `.claude/hooks/`, which is sofar-owned and kept current, `.git/hooks/`
 * is the user's and is not version-controlled: overwriting a hook there is
 * unrecoverable. So this follows the `.gitattributes` precedent instead — a
 * file we did not write is left exactly alone and reported, never merged into.
 *
 * `core.hooksPath` decides WHERE, and it is resolved rather than merely
 * detected. Setting it to some other directory makes `.git/hooks` inert, and
 * installing there would look like success while silently doing nothing — the
 * one outcome worse than not installing at all. But a great many repos set it
 * to `.git/hooks` itself, explicitly and redundantly, and treating that as a
 * skip refuses to install into exactly the directory that would have been
 * chosen anyway. Found in the field, brillo 2026-08-13: `core.hooksPath =
 * /Users/jins/IO/brillo/.git/hooks`, attribution unavailable, and the message
 * told the user `.git/hooks` was inert when it was the live hooks dir.
 *
 * A path pointing ELSEWHERE (husky, lefthook, pre-commit) is still a skip, and
 * deliberately: those directories are tracked in the repo, so writing there
 * adds a committed file to the user's project rather than an untracked one
 * under `.git`. The skip now names the real directory and the exact line, which
 * "install it there by hand" did not.
 */
/**
 * Do two paths name the same directory? Compared by realpath, so a symlinked
 * checkout does not read as a different place; falls back to the literal
 * strings when either side does not exist yet, which is the honest answer
 * there — an unresolvable path cannot be shown to be ours.
 */
function sameDir(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return resolve(a) === resolve(b)
  }
}

function installGitHook(rootDir: string, report: string[]): void {
  for (const hook of GIT_HOOKS) installOneGitHook(rootDir, hook, report)
}

function installOneGitHook(rootDir: string, hook: GitHookSpec, report: string[]): void {
  // The COMMON dir, never the per-worktree one: git runs hooks from the common
  // dir, so a hook written into `.git/worktrees/<name>/hooks` never fires
  // (verified, git 2.50.1). Installing there would report success and silently
  // do nothing — the exact outcome the core.hooksPath check below exists to
  // prevent, arrived at by a different route.
  const dir = commonGitDir(rootDir)
  if (dir === null) {
    report.push(`skipped .git/hooks/${hook.name} (not a git repo — no ${hook.purpose})`)
    return
  }
  const ours = join(dir, 'hooks')
  const hooks = effectiveHooksDir(rootDir, dir)
  if (hooks.configured !== null && !sameDir(hooks.dir, ours)) {
    report.push(
      `skipped ${hook.name} (core.hooksPath is ${hooks.configured}, so .git/hooks is inert) — ` +
        `add ${hook.line} to ${join(hooks.configured, hook.name)} for ${hook.purpose}`,
    )
    return
  }

  const path = join(ours, hook.name)
  if (existsSync(path)) {
    const existing = readFileSync(path, 'utf8')
    if (existing === hook.shim) {
      report.push(`unchanged .git/hooks/${hook.name}`)
      return
    }
    if (!existing.includes(hook.marker)) {
      report.push(`skipped .git/hooks/${hook.name} (yours — add ${hook.line} to it for ${hook.purpose})`)
      return
    }
    // Ours from an older version: keep it current, same as the .claude shims.
    assertNotSymlink(path)
    put(path, hook.shim)
    chmodSync(path, 0o755)
    report.push(`updated .git/hooks/${hook.name}`)
    return
  }
  mkdirSync(join(dir, 'hooks'), { recursive: true })
  assertNotSymlink(path)
  put(path, hook.shim)
  chmodSync(path, 0o755)
  report.push(`created .git/hooks/${hook.name}`)
}

function installShims(rootDir: string, dir: string, shims: readonly ShimSpec[], report: string[]): Change[] {
  const hooksDir = join(rootDir, dir)
  ensureDir(hooksDir, rootDir)
  const changes: Change[] = []
  for (const shim of shims) {
    const path = join(hooksDir, shim.file)
    assertNotSymlink(path) // sofar-owned: chmod below must never reach through a link
    const change = writeIfChanged(path, shim.text) // shims are sofar-owned: kept current
    if ((statSync(path).mode & 0o777) !== 0o755) chmodSync(path, 0o755)
    report.push(`${change} ${dir}/${shim.file}`)
    changes.push(change)
  }
  return changes
}

/**
 * Remove the shims a Cursor-only install kept under `.cursor/hooks/sofar/`
 * once Claude Code's directory holds them (D36), and the subdirectory with
 * them. Only our file names in our own subdirectory are touched.
 */
function removeCursorShims(rootDir: string, report: string[]): void {
  const { dir } = SHIM_HOMES.cursor
  let removed = 0
  for (const shim of SHIMS) {
    const path = join(rootDir, dir, shim.file)
    if (!existsSync(path)) continue
    drop(path)
    report.push(`removed ${dir}/${shim.file} (shims now in ${SHIM_HOMES.claude.dir}/)`)
    removed++
  }
  if (removed === 0) return
  for (const rel of [dir, dirname(dir)]) {
    const path = join(rootDir, rel)
    if (existsSync(path) && readdirSync(path).length === 0) rmdirSync(path)
  }
}

/** Does any entry for this event already run our command? (match on command path) */
function hasCommand(entries: unknown[], command: string): boolean {
  return entries.some(
    (entry) =>
      isObj(entry) &&
      Array.isArray(entry.hooks) &&
      entry.hooks.some((h) => isObj(h) && h.command === command),
  )
}

/**
 * Matchers a sofar ever shipped for an event. On re-init an entry of OURS
 * carrying one is moved in place to this run's matcher: an entry is otherwise
 * left exactly as found, so a new matcher would never reach a repo that was
 * initialized before it (memory-lead 2.1, D6 added Read and Grep;
 * invisible-layer 1.4, D1 took them out again unless SOFAR_READ_NOTICES=on).
 * Any other matcher is the user's, and is kept.
 */
const SHIPPED_MATCHERS: Partial<Record<ShimSpec['event'], readonly string[]>> = {
  PostToolUse: ['Edit|Write|MultiEdit|Bash', 'Edit|Write|MultiEdit|Bash|Read|Grep'],
  PreToolUse: ['Bash'],
}
const SHIPPED_CURSOR_MATCHERS: Partial<Record<ShimSpec['event'], readonly string[]>> = {
  PostToolUse: ['Shell|Write', 'Shell|Write|Read'],
}

/**
 * Add the keys `shim.entry` names to our hook object on `entry` where they are
 * missing (invisible-layer 1.2: a capture hook turned `async`); true when it
 * changed. A key already present, whatever its value, is the user's.
 */
function addEntryKeys(entry: Obj, command: string, keys: ShimSpec['entry']): boolean {
  if (keys === undefined || !Array.isArray(entry.hooks)) return false
  let changed = false
  for (const hook of entry.hooks) {
    if (!isObj(hook) || hook.command !== command) continue
    for (const [key, value] of Object.entries(keys)) {
      if (key in hook) continue
      hook[key] = value
      changed = true
    }
  }
  return changed
}

/** Move a shipped matcher on `entry` to `current`; true when it changed. */
function widenMatcher(entry: Obj, current: string | undefined, shipped: readonly string[] | undefined): boolean {
  if (current === undefined || typeof entry.matcher !== 'string' || entry.matcher === current) return false
  if (!(shipped ?? []).includes(entry.matcher)) return false
  entry.matcher = current
  return true
}

function mergeSettings(
  rootDir: string,
  statusline: boolean,
  report: string[],
): { statuslineAbsent: boolean } {
  const path = join(rootDir, '.claude', 'settings.json')
  const settings = readJSONObject(path, '.claude/settings.json')

  if (settings.hooks !== undefined && !isObj(settings.hooks)) {
    throw new InitAbort('.claude/settings.json has a non-object "hooks" key — refusing to modify it.')
  }
  const hooks: Obj = isObj(settings.hooks) ? settings.hooks : {}

  let added = 0
  let widened = 0
  for (const shim of SHIMS) {
    const existing = hooks[shim.event]
    if (existing !== undefined && !Array.isArray(existing)) {
      throw new InitAbort(
        `.claude/settings.json hooks.${shim.event} is not an array — refusing to modify it.`,
      )
    }
    const entries: unknown[] = Array.isArray(existing) ? existing : []
    const command = hookCommand(shim.file)
    const matcher = shimMatcher(shim)
    for (const entry of entries) {
      const ours = isObj(entry) && Array.isArray(entry.hooks) && entry.hooks.some((h) => isObj(h) && h.command === command)
      if (ours && widenMatcher(entry, matcher, SHIPPED_MATCHERS[shim.event])) widened++
      if (ours && addEntryKeys(entry, command, shim.entry)) widened++
    }
    if (!hasCommand(entries, command)) {
      entries.push({
        ...(matcher !== undefined ? { matcher } : {}),
        hooks: [{ type: 'command', command, ...(shim.entry ?? {}) }],
      })
      added++
    }
    hooks[shim.event] = entries
  }

  // statusLine (--statusline, D4 informed re-test): merged ONLY when the key
  // is absent — an existing entry, ours or customized, is never rewritten.
  let statuslineNote = ''
  let statuslineWiredNow = false
  if (statusline) {
    if (settings.statusLine === undefined) {
      settings.statusLine = STATUSLINE_SETTINGS_ENTRY
      statuslineWiredNow = true
      statuslineNote = ' (statusLine wired)'
    } else {
      statuslineNote = isSofarStatusline(settings.statusLine)
        ? ' (statusLine already wired)'
        : ' (existing statusLine kept)'
    }
  }
  const statuslineAbsent = settings.statusLine === undefined

  if (added === 0 && widened === 0 && !statuslineWiredNow && existsSync(path)) {
    report.push(`unchanged .claude/settings.json${statuslineNote}`)
    return { statuslineAbsent }
  }
  settings.hooks = hooks
  report.push(`${writeIfChanged(path, stableJSON(rootDir, path, settings))} .claude/settings.json${statuslineNote}`)
  return { statuslineAbsent }
}

/**
 * Merge the sofar server into an MCP config file: `.mcp.json` for Claude Code,
 * `.cursor/mcp.json` for Cursor, which never reads a root .mcp.json for a
 * project (r1-fixes 6.2, D34). Same entry, same theirs-wins rule. Returns the
 * change, so init can say what Cursor still needs from the operator.
 */
function mergeMcpJson(rootDir: string, rel: string, report: string[]): Change {
  const path = join(rootDir, rel)
  const config = readJSONObject(path, rel)

  if (config.mcpServers !== undefined && !isObj(config.mcpServers)) {
    throw new InitAbort(`${rel} has a non-object "mcpServers" key — refusing to modify it.`)
  }
  const servers: Obj = isObj(config.mcpServers) ? config.mcpServers : {}

  if (servers.sofar !== undefined && existsSync(path)) {
    report.push(`unchanged ${rel}`) // user may have customized the entry — theirs wins
    return 'unchanged'
  }
  servers.sofar = mcpRegistration().mcpServers.sofar
  config.mcpServers = servers
  ensureDir(dirname(path))
  const change = writeIfChanged(path, stableJSON(rootDir, path, config))
  report.push(`${change} ${rel}`)
  return change
}

/**
 * Cursor's native event for each shim (r1-fixes 6.6, D34), with the fields its
 * hooks.json takes per entry. The COMMAND is not here on purpose: it is the
 * shim's hookCommand, byte-identical to the .claude/settings.json entry,
 * because Cursor also runs .claude/settings.json hooks and drops a Claude hook
 * only when the event AND the command string match one of its own — any other
 * spelling fires every shim twice, in parallel.
 *
 * `Shell|Write` are Cursor's tool names (it folds Edit into Write). The stop
 * gate's loop_limit of 1 matches Claude Code's stop_hook_active: hold a session
 * once, never loop it.
 */
export const CURSOR_HOOKS: Readonly<
  Partial<Record<ShimSpec['event'], { event: string; matcher?: string; readMatcher?: string; loop_limit?: number }>>
> = {
  SessionStart: { event: 'sessionStart' },
  UserPromptSubmit: { event: 'beforeSubmitPrompt' },
  PreToolUse: { event: 'preToolUse', matcher: 'Shell' },
  PostToolUse: { event: 'postToolUse', matcher: 'Shell|Write', readMatcher: 'Shell|Write|Read' },
  PostToolUseFailure: { event: 'postToolUseFailure', matcher: 'Shell|Write' },
  Stop: { event: 'stop', loop_limit: 1 },
  SessionEnd: { event: 'sessionEnd' },
}

/**
 * Merge sofar's hooks into .cursor/hooks.json (r1-fixes 6.6, D34). Native
 * entries are needed even though Cursor imports the Claude ones: its CLI UI
 * fires stop and prompt hooks only when hooks.json defines that event, and an
 * imported stop hook has no loop cap. Merged like settings.json — an entry with
 * our command already present is left as the user has it.
 *
 * `home` is where the shims live (D36). When it is Claude Code's, an entry
 * still running the Cursor-only copy is repointed in place — its other keys
 * kept — because only a byte-identical command stops Cursor firing the
 * imported Claude hook beside it (D34). `add` is false when Cursor was not
 * picked this run: its entries are only repointed, never added to.
 */
function mergeCursorHooks(rootDir: string, home: ShimHome, add: boolean, report: string[]): void {
  const rel = '.cursor/hooks.json'
  const path = join(rootDir, rel)
  const config = readJSONObject(path, rel)

  if (config.hooks !== undefined && !isObj(config.hooks)) {
    throw new InitAbort(`${rel} has a non-object "hooks" key — refusing to modify it.`)
  }
  const hooks: Obj = isObj(config.hooks) ? config.hooks : {}

  let added = 0
  let moved = 0
  let widened = 0
  for (const shim of shimsFor('cursor')) {
    const { event, readMatcher, loop_limit } = CURSOR_HOOKS[shim.event]!
    const matcher = readMatcher !== undefined && readNoticesEnabled() ? readMatcher : CURSOR_HOOKS[shim.event]!.matcher
    const existing = hooks[event]
    if (existing !== undefined && !Array.isArray(existing)) {
      throw new InitAbort(`${rel} hooks.${event} is not an array — refusing to modify it.`)
    }
    const entries: unknown[] = Array.isArray(existing) ? existing : []
    const command = hookCommand(shim.file, home)
    if (home === 'claude') {
      const stale = hookCommand(shim.file, 'cursor')
      for (const entry of entries) {
        if (isObj(entry) && entry.command === stale) {
          entry.command = command
          moved++
        }
      }
    }
    for (const entry of entries) {
      if (isObj(entry) && entry.command === command && widenMatcher(entry, matcher, SHIPPED_CURSOR_MATCHERS[shim.event])) widened++
    }
    if (add && !entries.some((entry) => isObj(entry) && entry.command === command)) {
      entries.push({
        command,
        ...(matcher !== undefined ? { matcher } : {}),
        ...(loop_limit !== undefined ? { loop_limit } : {}),
      })
      added++
    }
    if (entries.length > 0) hooks[event] = entries
  }

  if (added === 0 && moved === 0 && widened === 0 && existsSync(path)) {
    report.push(`unchanged ${rel}`)
    return
  }
  if (config.version === undefined) config.version = 1 // Cursor requires it; first key in a new file
  config.hooks = hooks
  ensureDir(dirname(path))
  const note = moved > 0 ? ` (hooks repointed to ${SHIM_HOMES.claude.dir}/)` : ''
  report.push(`${writeIfChanged(path, stableJSON(rootDir, path, config))} ${rel}${note}`)
}

/**
 * Merge sofar's hooks into .codex/hooks.json (agents-parity 2.1, D5). The file
 * has Claude Code's shape — matcher groups each holding a `hooks` array — so it
 * merges the way settings.json does: an entry already running our command is
 * left as the user has it, which matters doubly here, because Codex asks the
 * operator to trust any entry again once its bytes change. Returns the change,
 * so init can say what Codex still needs.
 */
function mergeCodexHooks(rootDir: string, report: string[]): Change {
  const rel = '.codex/hooks.json'
  const path = join(rootDir, rel)
  const config = readJSONObject(path, rel)

  if (config.hooks !== undefined && !isObj(config.hooks)) {
    throw new InitAbort(`${rel} has a non-object "hooks" key — refusing to modify it.`)
  }
  const hooks: Obj = isObj(config.hooks) ? config.hooks : {}

  let added = 0
  for (const shim of CODEX_SHIMS) {
    const existing = hooks[shim.event]
    if (existing !== undefined && !Array.isArray(existing)) {
      throw new InitAbort(`${rel} hooks.${shim.event} is not an array — refusing to modify it.`)
    }
    const entries: unknown[] = Array.isArray(existing) ? existing : []
    const command = codexHookCommand(shim.file)
    if (!hasCommand(entries, command)) {
      const { matcher, timeout, additionalContextLimit } = CODEX_HOOKS[shim.event] ?? {}
      entries.push({
        ...(matcher !== undefined ? { matcher } : {}),
        hooks: [
          {
            type: 'command',
            command,
            ...(timeout !== undefined ? { timeout } : {}),
            ...(additionalContextLimit !== undefined ? { additionalContextLimit } : {}),
          },
        ],
      })
      added++
    }
    hooks[shim.event] = entries
  }

  if (added === 0 && existsSync(path)) {
    report.push(`unchanged ${rel}`)
    return 'unchanged'
  }
  config.hooks = hooks
  ensureDir(dirname(path))
  const change = writeIfChanged(path, stableJSON(rootDir, path, config))
  report.push(`${change} ${rel}`)
  return change
}

/**
 * Register sofar's MCP server in .codex/config.toml (agents-parity 2.2, D7).
 * The table is appended after the file's own bytes, never re-serialized, and
 * an existing sofar server is the user's, as in .mcp.json. When the file
 * defines `mcp_servers` in a form a new table would clash with, or cannot be
 * scanned, it is left as it is and `userStep` is true, so init names the one
 * user-level step. It stays quiet when the user's own config.toml already
 * registers sofar.
 */
function mergeCodexMcp(
  rootDir: string,
  home: string | undefined,
  table: string,
  report: string[],
): { change: Change; userStep: boolean } {
  const path = join(rootDir, CODEX_CONFIG)
  const exists = existsSync(path)
  const text = exists ? readFileSync(path, 'utf8') : ''
  const state = codexMcpState(text)
  if (state === 'registered') {
    // A table sofar wrote, byte for byte, follows the tool set this run picks
    // (r4-fixes A2); any other sofar entry is the user's, and theirs wins.
    const swapped = withSofarTable(text, table)
    if (swapped !== null) {
      put(path, swapped)
      report.push(`updated ${CODEX_CONFIG} (the tools Codex lists from sofar)`)
      return { change: 'unchanged', userStep: false }
    }
    report.push(`unchanged ${CODEX_CONFIG}`)
    return { change: 'unchanged', userStep: false }
  }
  if (state === 'absent') {
    ensureDir(dirname(path))
    const { text: next, skipped } = directMerged(withSofarServer(text, table))
    put(path, next)
    const change = exists ? 'updated' : 'created'
    report.push(`${change} ${CODEX_CONFIG}`)
    if (skipped !== null) report.push(skipped)
    return { change, userStep: false }
  }
  const why =
    state === 'blocked' ? 'its mcp_servers is not in [mcp_servers.<name>] tables' : 'sofar could not read it as TOML'
  if (codexConfigRegistersSofar(codexUserConfigPath(home))) {
    report.push(`unchanged ${CODEX_CONFIG} (${why}; your user config registers sofar)`)
    return { change: 'unchanged', userStep: false }
  }
  report.push(`skipped ${CODEX_CONFIG} (${why}) — left as it is`)
  return { change: 'unchanged', userStep: true }
}

/**
 * Let Codex call sofar's tools directly under code mode (r3-fixes 2.7), in the
 * project file that registers sofar. The key is appended or inserted, never
 * re-serialized, and a user's own list wins. A code_mode the table form would
 * clash with is left as it is, with the line to add by hand.
 */
function mergeCodexDirect(rootDir: string, report: string[]): void {
  const path = join(rootDir, CODEX_CONFIG)
  if (!existsSync(path)) return
  const text = readFileSync(path, 'utf8')
  if (codexMcpState(text) !== 'registered') return
  const { text: next, skipped } = directMerged(text)
  if (next !== text) {
    put(path, next)
    report.push(`updated ${CODEX_CONFIG} (Codex calls sofar's tools directly)`)
  }
  if (skipped !== null) report.push(skipped)
}

/** The file with the direct-call key, or as it was plus the line to add by hand. */
function directMerged(text: string): { text: string; skipped: string | null } {
  const state = codexDirectState(text)
  if (state === 'set') return { text, skipped: null }
  if (state === 'absent' || state === 'table') return { text: withSofarDirect(text, state), skipped: null }
  const why = state === 'blocked' ? 'its features.code_mode is not a [features.code_mode] table' : 'sofar could not read it as TOML'
  return { text, skipped: `skipped direct tool calls in ${CODEX_CONFIG} (${why}) — add \`${CODEX_DIRECT_KEY}\` under [features.code_mode] by hand` }
}

/**
 * Printed when init has just written .codex/hooks.json or .codex/config.toml:
 * Codex loads a project's .codex/ layer only for a trusted project, and runs a
 * hook only once the operator has reviewed its exact entry. init never writes
 * that trust — the gate is the operator's (D5).
 */
export const CODEX_TRUST_HINT = [
  'note: Codex loads .codex/ hooks and MCP servers only in a trusted project.',
  '  Trust the project when Codex asks, then open /hooks in Codex and trust',
  "  sofar's hooks. Codex asks again whenever a hook entry changes.",
].join('\n')

/**
 * Printed on a run that rewrote existing Codex shims but no hook entry
 * (r4-fixes A12): agents-parity D5 keeps .codex/hooks.json byte-stable so the
 * operator's trust holds, and the change lives in the shim. Should Codex hash
 * the script a hook runs as well, it asks once more; this says why.
 */
export const CODEX_SHIM_CHANGE_HINT = [
  "note: sofar's Codex hook shims changed (they now try the native core activated",
  '  for this user first); .codex/hooks.json is unchanged. If Codex asks you to',
  "  review sofar's hooks in /hooks again, this is why: trust them once more.",
].join('\n')

/**
 * Printed when .codex/config.toml could not take sofar's table (D7) and the
 * user's config does not register sofar either: the one step left, which
 * writes the user-level config.toml.
 */
export const CODEX_MCP_USER_STEP_HINT = [
  `note: sofar's MCP server is not registered for Codex, and ${CODEX_CONFIG} was left as it is.`,
  '  Register it once in your user config, for every project on this machine:',
  `    ${CODEX_MCP_ADD}`,
  `  then add \`${CODEX_TOOLS_APPROVAL}\` under [mcp_servers.sofar] there, so codex exec can call sofar's tools.`,
].join('\n')

/**
 * Printed when init has just registered sofar in .cursor/mcp.json: Cursor
 * starts no project MCP server until the operator approves it, and init never
 * writes that approval — the gate is the operator's (D34).
 */
export const CURSOR_MCP_HINT = [
  'note: Cursor starts a project MCP server only after you approve it once.',
  '  Approve `sofar` when Cursor asks (Settings → MCP), or run:',
  '    cursor-agent mcp enable sofar',
].join('\n')

/**
 * The marker-delimited span of a protocol block, trailing newline EXCLUDED so
 * comparisons never turn on whether a file ends in one. Null when the markers
 * are absent or unterminated — an unterminated block is left strictly alone,
 * since its real extent is unknown and guessing could eat user prose.
 */
function protocolSpan(text: string): { start: number; end: number } | null {
  const start = text.indexOf(PROTOCOL_START)
  if (start === -1) return null
  const endAt = text.indexOf(PROTOCOL_END, start)
  if (endAt === -1) return null
  return { start, end: endAt + PROTOCOL_END.length }
}

/**
 * What state is the block in this file? (speed-2 T6)
 *
 * - absent      no markers at all — nothing installed
 * - unterminated  opened but never closed; extent unknown, so hands off
 * - current     byte-matches the template
 * - stale       byte-matches a block sofar previously shipped → safe to refresh
 * - customized  matches nothing sofar ever wrote → the user's, leave it
 *
 * Shared by init (which acts on it) and doctor (which reports it) so the two
 * can never disagree about whether a repo's protocol is up to date.
 */
export type ProtocolBlockState = 'absent' | 'unterminated' | 'current' | 'stale' | 'customized'

export function classifyProtocolBlock(
  text: string,
  template: string,
  shipped: readonly string[],
): ProtocolBlockState {
  if (!text.includes(PROTOCOL_START)) return 'absent'
  const span = protocolSpan(text)
  if (span === null) return 'unterminated'
  const templateSpan = protocolSpan(template)
  if (templateSpan === null) return 'customized' // unreachable; the safe read
  const installed = text.slice(span.start, span.end)
  if (installed === template.slice(templateSpan.start, templateSpan.end)) return 'current'
  const known = shipped.some((old) => {
    const oldSpan = protocolSpan(old)
    return oldSpan !== null && old.slice(oldSpan.start, oldSpan.end) === installed
  })
  return known ? 'stale' : 'customized'
}

/**
 * The `sofar-write` skill at `rel` (r4-fixes A2): created when missing,
 * refreshed when it holds a skill sofar shipped, left alone when edited — a
 * hand-changed skill is the user's, like a customized protocol block.
 */
function installWriteSkill(rootDir: string, rel: string, report: string[]): void {
  const path = join(rootDir, rel)
  if (!existsSync(path)) {
    ensureDir(dirname(path))
    put(path, WRITE_SKILL)
    report.push(`created ${rel}`)
    return
  }
  const current = readText(path)
  if (current === WRITE_SKILL) {
    report.push(`unchanged ${rel}`)
    return
  }
  if (SHIPPED_WRITE_SKILLS.includes(current)) {
    put(path, WRITE_SKILL)
    report.push(`updated ${rel} (skill refreshed)`)
    return
  }
  report.push(`unchanged ${rel} (customized — sofar will not refresh it)`)
}

/**
 * Install a marker-delimited protocol block into a repo-root file — one
 * discipline for CLAUDE.md and AGENTS.md: create the file if missing, append
 * the block if the markers are absent, and refresh an installed block ONLY
 * when it byte-matches something sofar itself shipped (speed-2 T6).
 *
 * That match is the whole safety argument: it proves a previous sofar wrote
 * those bytes and nobody edited them, so replacing loses nothing. A block that
 * matches neither the current template nor any shipped predecessor has been
 * customized — it is reported and left exactly as it is. Text outside the
 * markers is never touched in any branch.
 */
function appendProtocolBlock(
  rootDir: string,
  file: string,
  block: string,
  shipped: readonly string[],
  report: string[],
): void {
  const path = join(rootDir, file)
  if (!existsSync(path)) {
    put(path, block)
    report.push(`created ${file} (sofar protocol block)`)
    return
  }
  const current = readFileSync(path, 'utf8')
  const state = classifyProtocolBlock(current, block, shipped)
  if (state === 'current') {
    report.push(`unchanged ${file} (protocol block current)`)
    return
  }
  if (state === 'customized' || state === 'unterminated') {
    report.push(`unchanged ${file} (protocol block customized — refresh it by hand)`)
    return
  }
  if (state === 'stale') {
    const span = protocolSpan(current)
    const templateSpan = protocolSpan(block)
    // Both are non-null whenever the state is 'stale' — it is derived from them.
    if (span !== null && templateSpan !== null) {
      const wanted = block.slice(templateSpan.start, templateSpan.end)
      put(path, current.slice(0, span.start) + wanted + current.slice(span.end))
      report.push(`updated ${file} (protocol block refreshed)`)
      return
    }
  }
  const separator = current.length === 0 ? '' : current.endsWith('\n') ? '\n' : '\n\n'
  put(path, `${current}${separator}${block}`)
  report.push(`updated ${file} (sofar protocol block appended)`)
}

// ---------------------------------------------------------------------------
// Confirmation styling (cli-ui 2.5). Wording is identical styled or plain —
// caps only add the ✓/✗ mark, color, and dim └ rails on the per-file detail
// lines — so piped output stays byte-identical to the unstyled report.
// Failure text lands on stderr, so it styles under the STDERR stream's caps
// (errCaps): a stdout TTY must not push escapes into a redirected stderr.
// ---------------------------------------------------------------------------

function renderReport(details: string[], result: string, caps: Caps): string {
  if (!caps.color) return [...details, result].join('\n')
  const style = createStyle(true)
  const symbols = symbolsFor(caps.unicode)
  return [
    ...details.map((line) => style.dim(`  ${symbols.elbow} ${line}`)),
    `${style.success(symbols.ok)} ${result}`,
  ].join('\n')
}

function renderFailure(message: string, caps: Caps): string {
  if (!caps.color) return message
  return `${createStyle(true).error(symbolsFor(caps.unicode).fail)} ${message}`
}

// ---------------------------------------------------------------------------
// Command.
// ---------------------------------------------------------------------------

export function runInit(
  rootDir: string,
  options: InitOptions = {},
  caps: Caps = stdoutCaps(),
  errCaps: Caps = stderrCaps(),
): CmdResult {
  const statusline = options.statusline === true
  const picked = new Set(options.agents ?? AGENTS)
  const v034 = payloadV034(options.env)
  const claude = picked.has('claude-code')
  const cursor = picked.has('cursor')
  const codex = picked.has('codex')
  const report: string[] = []
  let statuslineAbsent = false
  let cursorMcp: Change = 'unchanged'
  let codexHooks: Change = 'unchanged'
  let codexMcp: Change = 'unchanged'
  let codexUserStep = false
  let codexShimsUpdated = false
  // The consent set before this run (r4-fixes A11): its journal line adopts
  // the wired set when it is the clone's first consent-era line, and an
  // explicit choice that writes nothing is still recorded when it grants.
  const consentBefore: Consent | null = options.journal === undefined ? null : readConsent(rootDir, options.journal.env)
  const wiredBefore = consentBefore === null ? [] : wiredAgents(rootDir)
  runWrites = []
  runRoot = rootDir
  let aborted = false
  try {
    initSofarDir(rootDir, report)
    ensureGitattributes(rootDir, report)
    // Shims serve every hooked agent from one home (D36). A Cursor-only
    // install that now gains Claude Code moves them, and Cursor's entries
    // follow even when Cursor itself was not picked this run.
    const home = shimHomeFor(rootDir, picked)
    const cursorOnOwnShims =
      home === 'claude' && runsShimFrom(readText(join(rootDir, '.cursor', 'hooks.json')), 'cursor')
    if (claude || cursor || cursorOnOwnShims) installShims(rootDir, SHIM_HOMES[home].dir, shimsFor(home), report)
    if (codex) codexShimsUpdated = installShims(rootDir, CODEX_SHIM_DIR, CODEX_SHIMS, report).includes('updated')
    installGitHook(rootDir, report)
    if (claude) {
      statuslineAbsent = mergeSettings(rootDir, statusline, report).statuslineAbsent
      mergeMcpJson(rootDir, '.mcp.json', report)
      mergeMcpAllow(rootDir, report)
    } else if (statusline) {
      report.push('skipped statusLine (Claude Code not selected)')
    }
    if (cursor || cursorOnOwnShims) mergeCursorHooks(rootDir, home, cursor, report)
    if (cursorOnOwnShims) removeCursorShims(rootDir, report)
    if (cursor) cursorMcp = mergeMcpJson(rootDir, '.cursor/mcp.json', report)
    if (codex) {
      codexHooks = mergeCodexHooks(rootDir, report)
      const tools = options.codexTools !== undefined ? options.codexTools : v034 ? null : CODEX_DEFAULT_TOOLS
      const mcp = mergeCodexMcp(rootDir, options.home, codexMcpTable(tools), report)
      codexMcp = mcp.change
      codexUserStep = mcp.userStep
      if (mcp.change === 'unchanged' && !mcp.userStep) mergeCodexDirect(rootDir, report)
    }
    if (claude) {
      appendProtocolBlock(rootDir, 'CLAUDE.md', protocolBlock(), shippedProtocolBlocks(), report)
      // The CLI loop as a skill (r4-fixes A2): a session whose MCP server is
      // not approved yet has nothing else to write with.
      if (!v034) installWriteSkill(rootDir, WRITE_SKILL_PATHS.claude, report)
    }
    if (options.promptCapture !== undefined && options.promptCapture !== promptCaptureEnabled(rootDir)) {
      setPromptCapture(rootDir, options.promptCapture)
      report.push(`${options.promptCapture ? 'enabled' : 'disabled'} prompt capture for this clone (kept outside the repo)`)
    }
    // AGENTS.md is the file Cursor always reads and the only protocol file
    // Codex reads (D36).
    // With every reader hooked and MCP-wired it is the thin block, and the CLI
    // loop moves to the skill (r4-fixes A2).
    if (cursor || codex) {
      const agentsBlock = agentsBlockFor(rootDir, options.home, options.env)
      appendProtocolBlock(rootDir, 'AGENTS.md', agentsBlock.template, agentsBlock.shipped, report)
      if (agentsBlock.thin) installWriteSkill(rootDir, WRITE_SKILL_PATHS.agents, report)
    }
  } catch (err) {
    aborted = true
    if (err instanceof InitAbort || err instanceof UnsafePathError) return fail(renderFailure(`sofar init: ${err.message}`, errCaps))
    throw err
  } finally {
    const writes = runWrites ?? []
    runWrites = null
    runRoot = null
    const j = options.journal
    const explicit = j?.selection === 'flag' || j?.selection === 'picker'
    const grants =
      consentBefore !== null && explicit && (consentBefore.recorded ? [...picked].some((id) => !consentBefore.chosen.has(id)) : false)
    if (j !== undefined && consentBefore !== null && (writes.length > 0 || grants)) {
      const skipped = orderAgents(options.skipped ?? [])
      appendWiringEntry(
        rootDir,
        {
          ts: (j.now ?? (() => new Date().toISOString()))(),
          sofar: SOFAR_VERSION,
          root: rootDir,
          cwd: j.cwd,
          argv: [...j.argv],
          tty: j.tty,
          command: 'init',
          selection: j.selection,
          agents: orderAgents(picked),
          ...(consentBefore.recorded ? {} : { adopted: wiredBefore }),
          ...(skipped.length > 0 ? { skipped } : {}),
          result: aborted ? 'aborted' : 'ok',
          files: writes.map((w) => ({ ...w, path: journalPath(rootDir, w.path) })),
        },
        j.env,
      )
    }
  }
  const changed = report.filter((line) => !line.startsWith('unchanged')).length
  const result =
    changed === 0
      ? 'sofar init: already initialized — nothing to do'
      : `sofar init: done (${changed} change${changed === 1 ? '' : 's'})`
  const lines = [renderReport(report, result, caps)]
  // r4-fixes A11: a wired agent with no recorded choice is never rewritten
  // by a run that did not name it; say so, with both ways out.
  for (const id of orderAgents(options.skipped ?? [])) lines.push('', unchosenNote(id))
  // The context ceiling's active values (context-ceiling 2.2), so the
  // operator sees what a long session will be told without asking for it.
  lines.push('', activeContextLine(rootDir, options.env))
  // Opt-in nudge (init-statusline D1): when the project settings carry no
  // statusLine and the flag was not passed, point at it. Unstyled, like the
  // scanner hint — and always BEFORE it: the scanner hint keeps the final
  // slot (SPEC §CLI).
  // The hint claims the statusline is "not wired", so it must not fire when
  // the personal ~/.claude/settings.json already wires it (D15): that file
  // applies to every project, so a project with no statusLine of its own is
  // already showing sofar's line and there is nothing to opt into.
  if (claude && !statusline && statuslineAbsent && !userStatuslineWired(options.home)) {
    lines.push('', STATUSLINE_HINT)
  }
  // Cursor's MCP approval (r1-fixes 6.2, D34): said once, on the run that
  // registered the server, since a re-run changes nothing Cursor must approve.
  if (cursorMcp !== 'unchanged') lines.push('', CURSOR_MCP_HINT)
  // Codex's project trust and hook review (D5), on the same terms: said on the
  // run that wrote the entries, since only a changed entry needs reviewing
  // again. The user-level step (D7) is said on every run that still needs it.
  if (codexHooks !== 'unchanged' || codexMcp !== 'unchanged') lines.push('', CODEX_TRUST_HINT)
  else if (codexShimsUpdated) lines.push('', CODEX_SHIM_CHANGE_HINT)
  if (codexUserStep) lines.push('', CODEX_MCP_USER_STEP_HINT)
  // Formatter defence (r1-fixes 1.4, D7): a formatter or linter that will
  // process .sofar/ gets the same treatment as the scanner below — init only
  // names it, `sofar doctor --fix` writes each tool's exclusion. Before the
  // scanner hint, which keeps the final slot (SPEC §CLI).
  const formatters = formatterHint(rootDir)
  if (formatters !== null) lines.push('', formatters)
  // Scanner defense (task 10.1, D-P10): if a tree-wide class scanner will
  // ingest .sofar/, raise the exclusion hint as the FINAL output. init only
  // flags it; `sofar doctor --fix` does the precise, path-aware insert.
  // The hint stays unstyled: its last line is a copy-pasteable directive.
  const hint = scannerHint(rootDir)
  if (hint !== null) lines.push('', hint)
  return ok(`${lines.join('\n')}\n`)
}

export interface AgentPrompt {
  input: PickerInput
  output: PickerOutput
  /** True only when input and output are both a live terminal (not CI, not TERM=dumb). */
  interactive: boolean
  caps: Caps
  /** Machine probe override — tests only. */
  machine?: MachineProbe
}

export type AgentChoice =
  /** `skipped`: wired agents left as they are for want of a recorded choice (r4-fixes A11). */
  | { agents: AgentId[]; skipped?: AgentId[] }
  | { error: string }
  | { cancelled: true }

export interface AgentResolution {
  /** `--refresh`: rewire exactly the wired set, never ask (r4-fixes R12). */
  refresh?: boolean
  /** The command a refusal tells the operator to run — `sofar init` plus any `--root`. */
  command?: string
  /** This clone's consent set (r4-fixes A11); read from its wiring journal when absent. */
  consent?: Consent
}

/**
 * Which agents this init run sets up (r1-fixes 7.1, D35; r4-fixes R12): the
 * hosts written are always within `--agents` ?? the wired set ?? a refusal.
 *
 * - `--agents` wins, and names the set this run writes.
 * - A repo already wired is rewired for exactly its wired set, in every mode:
 *   `--refresh` and a run with no terminal take it as it is, and the picker
 *   pre-selects it alone, so Enter never adds an agent that is merely
 *   installed on this machine (the Cursor incident, r3-fixes 2.15).
 * - A first init asks on a terminal, the picker seeded with the agents found
 *   on this machine (every agent when none is). With no terminal it refuses —
 *   never "all" (r1-fixes D36's default, superseded) — naming the agents found
 *   and the exact command to run.
 * - The wired set means the wired agents this clone CHOSE (r4-fixes A11): a
 *   wired agent no journal line records choosing is left as it is — skipped,
 *   and named — so a host arrives in this clone's writes only by an explicit
 *   choice. A clone whose journal predates consent has every wired agent
 *   standing as chosen (wiring-journal.ts, the bridge).
 */
export async function resolveInitAgents(
  rootDir: string,
  flag: string | undefined,
  prompt: AgentPrompt,
  how: AgentResolution = {},
): Promise<AgentChoice> {
  const command = how.command ?? 'sofar init'
  if (flag !== undefined && how.refresh === true) {
    return { error: '--refresh rewires the agents already wired here and --agents names them — pass one, not both' }
  }
  if (flag !== undefined) return parseAgents(flag)
  const wired = wiredAgents(rootDir)
  const chosen = consentedWired(wired, how.consent ?? readConsent(rootDir))
  const unchosen = wired.filter((id) => !chosen.includes(id))
  if (wired.length > 0 && (how.refresh === true || !prompt.interactive)) {
    if (chosen.length === 0) {
      return {
        error: [
          `${unchosen.map((id) => AGENT_LABELS[id]).join(', ')} ${unchosen.length === 1 ? 'is' : 'are'} wired here, but this clone's wiring journal records no choice of ${unchosen.length === 1 ? 'it' : 'them'}, so nothing was written`,
          `  keep ${unchosen.length === 1 ? 'it' : 'them'} current: ${command} --agents ${unchosen.join(',')}`,
          `  or remove what sofar wrote: ${unchosen.map((id) => `sofar uninit --agent ${id}`).join('; ')}`,
        ].join('\n'),
      }
    }
    return unchosen.length > 0 ? { agents: chosen, skipped: unchosen } : { agents: chosen }
  }
  const machine = agentsOnMachine(prompt.machine)
  if (how.refresh === true) {
    return { error: firstInitRefusal('--refresh found no agent wired here to refresh, so nothing was written', machine, command) }
  }
  if (!prompt.interactive) {
    return {
      error: firstInitRefusal(
        'no --agents and no terminal to ask on, and a first init sets up only the agents you name — nothing was written',
        machine,
        command,
      ),
    }
  }
  const found = orderAgents([...machine, ...wired])
  // Enter confirms only what this clone chose; an unchosen wired agent is
  // listed, unselected, for the operator to take or leave (A11).
  const preselected = wired.length > 0 ? (chosen.length > 0 ? chosen : wired) : machine.length > 0 ? machine : [...AGENTS]
  const agents = await pickAgents(preselected, found, prompt.input, prompt.output, prompt.caps)
  return agents === null ? { cancelled: true } : { agents }
}

/** The note for a wired agent a run left as it is (r4-fixes A11). */
export function unchosenNote(id: AgentId): string {
  return [
    `note: left ${AGENT_LABELS[id]} as it is — it is wired here, but this clone's wiring journal`,
    '  records no choice of it, and a run that names no agents writes only chosen ones.',
    `  Keep it current: sofar init --agents ${id}   Remove what sofar wrote: sofar uninit --agent ${id}`,
  ].join('\n')
}

/** The refusal a first init without a choice prints: what is on this machine, and the command that names it. */
function firstInitRefusal(why: string, machine: readonly AgentId[], command: string): string {
  const found = machine.length > 0 ? machine.map((id) => `${AGENT_LABELS[id]} (${id})`).join(', ') : 'none'
  const ids = machine.length > 0 ? machine.join(',') : AGENTS[0]
  return [
    why,
    `  agents found on this machine: ${found}`,
    `  run: ${command} --agents ${ids}`,
    `  (name only the agents this repo uses: ${AGENTS.join(', ')}, comma-separated, or all)`,
  ].join('\n')
}

/**
 * init's root (r4-fixes R12): `--root` as given, else the git toplevel of the
 * working directory, else the working directory. Never the record found by
 * r3-fixes D12's walk-up, which every other command keeps: wiring lands where
 * the operator is, not wherever a `.sofar/` happens to sit above them.
 */
export function initRoot(cwd: string, root: string | undefined): string {
  return resolve(root ?? gitToplevel(cwd) ?? cwd)
}

export interface InitCommandOptions {
  agents?: string
  refresh?: boolean
  root?: string
  statusline?: boolean
  promptCapture?: boolean
  /** `--codex-tools` (r4-fixes A2): end_session (default), all, none, or a list. */
  codexTools?: string
}

export interface InitCommandContext extends AgentPrompt {
  cwd: string
  /** The argv after `sofar`, for the wiring journal. */
  argv: readonly string[]
  /** Home override for runInit's personal-settings checks — tests only. */
  home?: string
  /** Wiring-journal overrides — tests only. */
  journalEnv?: StateEnv
  now?: () => string
}

/** `sofar init` end to end: the root, the agents (or a refusal), the wiring, the journal line. */
export async function runInitCommand(opts: InitCommandOptions, ctx: InitCommandContext): Promise<CmdResult> {
  const codexTools = opts.codexTools === undefined ? undefined : parseCodexTools(opts.codexTools, TOOL_NAMES)
  if (codexTools !== undefined && codexTools !== null && 'error' in codexTools) return fail(`sofar init: ${codexTools.error}`)
  const root = initRoot(ctx.cwd, opts.root)
  const command = opts.root === undefined ? 'sofar init' : `sofar init --root ${shellQuote(opts.root)}`
  const consent = readConsent(root, ctx.journalEnv)
  const choice = await resolveInitAgents(root, opts.agents, ctx, {
    refresh: opts.refresh === true,
    command,
    consent,
  })
  if ('error' in choice) return fail(`sofar init: ${choice.error}`)
  if ('cancelled' in choice) return fail('sofar init: cancelled — nothing written')
  const selection: WiringSelection =
    opts.agents !== undefined ? 'flag' : opts.refresh === true ? 'refresh' : ctx.interactive ? 'picker' : 'wired'
  return runInit(root, {
    statusline: opts.statusline === true,
    agents: choice.agents,
    ...(choice.skipped === undefined ? {} : { skipped: choice.skipped }),
    ...(opts.promptCapture === undefined ? {} : { promptCapture: opts.promptCapture }),
    ...(codexTools === undefined ? {} : { codexTools: codexTools as readonly string[] | null }),
    ...(ctx.home === undefined ? {} : { home: ctx.home }),
    journal: {
      argv: ctx.argv,
      cwd: ctx.cwd,
      tty: ctx.interactive,
      selection,
      ...(ctx.journalEnv === undefined ? {} : { env: ctx.journalEnv }),
      ...(ctx.now === undefined ? {} : { now: ctx.now }),
    },
  })
}

/** A path as one shell word: bare when safe, single-quoted otherwise. */
function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * The rent-meter opt-in hint — printed by plain init while the project
 * settings has no statusLine. A project-level statusLine shadows a personal
 * ~/.claude/settings.json one, which is exactly why wiring it stays opt-in
 * (felt-cost D4): the hint names the trade so the choice is informed.
 */
export const STATUSLINE_HINT = [
  'note: Claude Code statusline not wired. `sofar statusline` renders the',
  '  rent-meter (model, dir, branch, record progress, context %, cache',
  '  health) in the status bar. Opt in with either:',
  '    sofar init --statusline      (with the rest of init)',
  '    sofar statusline --install   (the line alone, any repo)',
  '  (a project statusLine shadows a personal ~/.claude/settings.json one —',
  '  skip this if you prefer yours)',
].join('\n')

/**
 * The formatter hint (r1-fixes 1.4) — printed when Biome, Prettier or
 * markdownlint is present and would still reach into .sofar/. Like the
 * scanner hint it names the fix and the hand-edit shape; unstyled for the
 * same reason. Null when every detected tool already excludes the record.
 */
function formatterHint(rootDir: string): string | null {
  const open = detectFormatterHazards(rootDir).filter((h) => !h.excluded)
  if (open.length === 0) return null
  const names = open.map((h) => h.label.replace(/ \(.*\)$/, ''))
  const lines = [
    `note: ${names.join(', ')} detected — ${open.length === 1 ? 'it' : 'they'} will process .sofar/ records`,
    '  (generated files nobody hand-edits), so checks go red on them and every',
    '  formatting pass rewrites the record. Keep it out of reach:',
    '    run `sofar doctor --fix`',
    '  or by hand:',
  ]
  for (const h of open) lines.push(`    ${h.file}: add ${h.directive}`)
  return lines.join('\n')
}

/**
 * The Tailwind-v4 scanner hint (task 10.1) — printed as init's final output
 * when a `tailwindcss@>=4` dependency is present. Generic on purpose: init
 * does not scan for the CSS entry (that is `sofar doctor`'s job); it points
 * the user at the automatic fix and shows the hand-edit shape.
 */
function scannerHint(rootDir: string): string | null {
  const tw = detectTailwindV4(rootDir)
  if (!tw.v4) return null
  const head = [
    `note: Tailwind v4 detected (tailwindcss ${tw.installed ?? tw.range}). Its content scanner`,
    '  ingests every non-gitignored file — including .sofar/ records — which can',
    '  bloat or break your CSS build. Exclude the record from scanning:',
  ]
  // `@source not` needs >= 4.1; naming it here on 4.0.x would hand the user a
  // build break, so pre-4.1 repos get the scan-base form instead (scanner-version-gate D1).
  if (!tw.sourceNot) {
    return [
      ...head,
      `    \`@source not\` needs Tailwind >= ${SOURCE_NOT_SINCE}${tw.installed === undefined ? ' (install deps to confirm yours)' : ''} — either`,
      '    upgrade and run `sofar doctor --fix`, or narrow the scan base on the',
      '    import so .sofar/ falls outside it (path relative to the stylesheet,',
      '    and anything outside it stops being scanned):',
      '    @import "tailwindcss" source("<your-template-dir>");',
    ].join('\n')
  }
  return [
    ...head,
    '    run `sofar doctor --fix`   (inserts `@source not` into your Tailwind entry)',
    '  or add this by hand after `@import "tailwindcss";`:',
    '    @source not "<relative-path>/.sofar";',
  ].join('\n')
}
