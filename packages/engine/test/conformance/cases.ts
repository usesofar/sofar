import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FixtureSpec, Materialized, Step } from './harness'
import { PAGED_CLAUSES, PAGED_POINTER } from '../../src/core/paged-clauses'

/**
 * The conformance catalogue (rust-core 1.2). One entry per golden file;
 * each runs a sequence of steps against a fresh copy of its fixture and
 * then diffs the record. Tags name the open decision a case depends on
 * (docs/HOTPATH.md §Open decisions) — `SOFAR_CONFORMANCE_SKIP=O2,O4,O5`
 * skips them until the run owner rules — and `full-cli` marks output the
 * fast path hands to the commander CLI: argv shapes a native core never
 * owns (docs/HOTPATH.md §Entry points and dispatch).
 */

export interface ConformanceCase {
  name: string
  fixture: FixtureSpec
  steps: Step[]
  tags?: string[]
  /**
   * The golden was written AHEAD of the code (rust-core D1): the task that
   * lands the behaviour. Until it does, the reference must match the golden
   * with that behaviour's bytes cut out (`TRAVEL_BLOCK`), and must NOT match
   * it whole — the day it does, drop this field.
   */
  ahead?: string
}

// ---------------------------------------------------------------------------
// Fixture specs.
// ---------------------------------------------------------------------------

/** This repo's own record, frozen at commit 7535e75 (55 initiatives, 7.6 MB of logs). */
const REPO: FixtureSpec = {
  record: 'records/repo',
  git: { branch: 'rust-core', head: '7535e751b81e3938ebf96984792761f41aa524b6' },
}
/** The same record on `main`, bound to session-driver, which other logs have outpaced; pushed and in sync. */
const REPO_ON_MAIN: FixtureSpec = {
  record: 'records/repo',
  git: {
    branch: 'main',
    head: 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00',
    upstream: 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00',
  },
}
const CELL_SHA = 'ce11ce11ce11ce11ce11ce11ce11ce11ce11ce11'
const CELL_OLD = '0ld00ld00ld00ld00ld00ld00ld00ld00ld00ld0'
const cell = (name: string, upstream?: string): FixtureSpec => ({
  record: `records/${name}`,
  git: { branch: 'main', head: CELL_SHA, ...(upstream !== undefined ? { upstream } : {}) },
})
const synthetic = (name: string, git: FixtureSpec['git'] = { branch: 'main', head: CELL_SHA }): FixtureSpec => ({
  record: `synthetic/${name}`,
  git,
})

/** drive-reach 1.3: `conf-session` launched LAUNCHED_RUN on another initiative, in another worktree. */
const LAUNCHED_RUN = '01M3QAAAAAAAAAAAAAAAAAAAAA'
function seedLaunched(m: Materialized, state: 'running' | 'stopped'): void {
  const base = join(m.home, '.local', 'state', 'sofar')
  mkdirSync(join(base, 'runs'), { recursive: true })
  mkdirSync(join(base, 'launched'), { recursive: true })
  writeFileSync(join(base, 'launched', 'conf-session.json'), `${JSON.stringify({ version: 1, runs: [LAUNCHED_RUN] })}\n`)
  const progress = {
    version: 1,
    run: LAUNCHED_RUN,
    slug: 'linked-context',
    worktree: '/elsewhere/sofar-linked',
    launched_by: 'conf-session',
    task: state === 'running' ? '3.2' : null,
    done: state === 'running' ? 4 : 7,
    total: 9,
    handoffs: state === 'running' ? 4 : 7,
    last_handoff: { reason: 'task_done', task: state === 'running' ? '3.1' : '3.4', session_id: 'driven-1' },
    state,
    ...(state === 'stopped' ? { stop_reason: 'needs_user' } : {}),
    updated: '2026-09-30T00:00:00.000Z',
  }
  writeFileSync(join(base, 'runs', `${LAUNCHED_RUN}.json`), `${JSON.stringify(progress)}\n`)
}

/** A prompt long enough for the hook to offer its id (r3-fixes 2.9, PROMPT_ANNOUNCE_MIN = 100). */
const CAPTURE_LONG =
  'Next: refunds. A refund never exceeds what was paid, and support sees every refund on the invoice it came from — “verbatim” ✓.'
/** This clone's prompt buffer directory under the scratch home. */
function promptDir(m: Materialized): string {
  const key = createHash('sha256').update(realpathSync(m.root)).digest('hex').slice(0, 32)
  return join(m.home, '.local', 'state', 'sofar', 'prompts', key)
}
/** A session's buffer file as the step left it, or a line saying there is none. */
/** The quiet Stop's deferred asks for a session (invisible-layer 1.3). */
const asksFile =
  (session: string) =>
  (m: Materialized): string => {
    const file = join(m.root, '.sofar', '.index', 'asks', `${session}.json`)
    return existsSync(file) ? readFileSync(file, 'utf8') : 'no asks file\n'
  }

/**
 * Waits (up to 10s) for a session's write-back to reach the log. The native
 * core files a derived write-back through a detached CLI (invisible-layer
 * 1.1), so the step after a quiet Stop waits for it, and the log's order is
 * the same on both legs.
 */
const filed =
  (session: string) =>
  (m: Materialized): void => {
    const needle = `"session":"${session}"`
    const until = Date.now() + 10_000
    const tick = new Int32Array(new SharedArrayBuffer(4))
    while (Date.now() < until) {
      const dir = join(m.root, '.sofar', 'initiatives')
      const done = readdirSync(dir).some((slug) => {
        const log = join(dir, slug, 'events.jsonl')
        return existsSync(log) && readFileSync(log, 'utf8').split('\n').some((l) => l.includes(needle) && l.includes('"type":"session_ended"'))
      })
      if (done) return
      Atomics.wait(tick, 0, 0, 20)
    }
  }

const promptBuffer =
  (session: string) =>
  (m: Materialized): string => {
    const file = join(promptDir(m), `${session}.jsonl`)
    return existsSync(file) ? readFileSync(file, 'utf8') : 'no buffer file\n'
  }

/** r4-fixes A10: a first prompt long enough to fingerprint a session. */
const LINEAGE_PROMPT = 'Build the session identity item from the research plan, then run the gates.'
/** A Claude Code registry file (`~/.claude/sessions/<pid>.json`) as the host writes it. */
function registryEntry(
  m: Materialized,
  file: number,
  sessionId: string,
  cwd: string,
  formerNames: Array<Record<string, unknown>> = [],
  pid: number = file,
): void {
  const dir = join(m.home, '.claude', 'sessions')
  mkdirSync(dir, { recursive: true })
  const entry = { pid, sessionId, cwd, procStart: 'Mon Oct  5 10:00:00 2026', name: `peer ${file}`, nameSource: 'hook', status: 'busy', ...(formerNames.length > 0 ? { formerNames } : {}) }
  writeFileSync(join(dir, `${file}.json`), `${JSON.stringify(entry)}\n`)
}

/** A registered session in the repo record's `speed` initiative (homeInitiative routing). */
const SPEED_SESSION = 'aefa6315-3725-4e4d-9f9a-224ff6f86ddb'
/** The last written-back session on `rust-core` at the snapshot. */
const RUST_CORE_SESSION = '38d26db0-c497-44bf-b41d-11623a8486f5'

/** syn.recall's record (memory-lead 4.3, D25): decisions and memories a prompt can reach. */
function recallSeed(m: Materialized): void {
  const line = (id: string, ts: string, type: string, payload: Record<string, unknown>): string =>
    JSON.stringify({ v: 1, id, ts, initiative: 'baseline', session: 'cli', source: 'cli', actor: 'agent', user: 'fixture@example.invalid', type, payload })
  const log = join(m.root, '.sofar', 'initiatives', 'baseline', 'events.jsonl')
  const added = [
    line('01M2Z0PCM00000000000000011', '2026-09-20T09:00:00.000Z', 'decision_logged', { chose: 'percent coupons apply before fixed amounts', over: 'fixed first', because: 'the operator said so', rule: 'Percent coupons come off before fixed coupons.' }),
    line('01M2Z0R7700000000000000012', '2026-09-20T09:01:00.000Z', 'decision_logged', { chose: 'store money as integer cents', over: 'floats', because: 'rounding errors in invoices' }),
    line('01M2Z0T1T00000000000000013', '2026-09-20T09:02:00.000Z', 'decision_logged', { chose: 'coupons never take a total below zero', over: 'negative totals as credit', because: 'refunds handle credit' }),
    line('01M2Z0VWD00000000000000014', '2026-09-20T09:03:00.000Z', 'memory_promoted', { text: 'Coupon stacking lives in apps/web/lib/coupons.ts; the provider flag is stackable.' }),
  ]
  writeFileSync(log, `${readFileSync(log, 'utf8')}${added.join('\n')}\n`)
}

/**
 * syn.merge-handles (r4-fixes U5): round 4's r1 merge in miniature. Both
 * branches minted the same ordinal: wt/order-caps filed its rule as D3, and
 * main its own D3. The branch's side goes in first: the rule, with its check,
 * and the file it guards.
 */
const CAPS_RULE_ID = '01M2Z2B0000000000000000031'
const MAIN_RULE_ID = '01M2Z2A0000000000000000032'
/** CAPS_RULE_ID's check suffix: 4 Crockford chars of its sha256 (core/handle.ts), computed here so the catalogue imports no engine code. */
const CAPS_SFX = ((): string => {
  const h = createHash('sha256').update(CAPS_RULE_ID).digest()
  const v = (h[0]! << 12) | (h[1]! << 4) | (h[2]! >> 4)
  const c = '0123456789abcdefghjkmnpqrstvwxyz'
  return c[(v >> 15) & 31]! + c[(v >> 10) & 31]! + c[(v >> 5) & 31]! + c[v & 31]!
})()
function handleLine(id: string, ts: string, session: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, id, ts, initiative: 'baseline', session, source: 'claude-code', actor: 'agent', user: 'fixture@example.invalid', type: 'decision_logged', payload })
}
function capsBranch(m: Materialized): void {
  mkdirSync(join(m.root, 'src', 'order'), { recursive: true })
  writeFileSync(join(m.root, 'src', 'order', 'caps.ts'), 'export const CAP = 12\n')
  const log = join(m.root, '.sofar', 'initiatives', 'baseline', 'events.jsonl')
  const rule = handleLine(CAPS_RULE_ID, '2026-09-20T10:01:00.000Z', 'wt-caps', {
    chose: 'cap an order at 12 cases',
    over: 'no cap',
    because: 'the warehouse said so',
    rule: 'Cap an order at 12 cases.',
    guard: 'path:src/order/**',
    check: { cmd: 'bun test tests/caps.test.ts' },
  })
  writeFileSync(log, `${readFileSync(log, 'utf8')}${rule}\n`)
}
/** The merge: main's D3 arrives by union merge, appended in file order but earlier by id, so it folds first. */
function mainMerged(m: Materialized): void {
  const log = join(m.root, '.sofar', 'initiatives', 'baseline', 'events.jsonl')
  const rule = handleLine(MAIN_RULE_ID, '2026-09-20T10:00:00.000Z', 'main-pick', {
    chose: 'pick newest first',
    over: 'FEFO',
    because: 'the operator said so',
    rule: 'Pick non-perishables newest first.',
    guard: 'path:src/pick/**',
  })
  writeFileSync(log, `${readFileSync(log, 'utf8')}${rule}\n`)
}

/**
 * syn.merge's repo (r3-fixes 2.11): the skeleton .git gives way to a real one
 * holding the S18 merge, every date pinned so every sha is too, and the
 * baseline record gains what the merge block reads — a session that ran
 * `bun test` green and ended before the merge, a guard on src/db.ts, and two
 * memories naming it, the first replaced by the second.
 */
/**
 * r4-fixes B3 (D20): a real repo whose bound test, four assertions, was
 * committed long before any session began — the base the test-loss ask
 * diffs against.
 */
function lossBaseline(m: Materialized): void {
  rmSync(join(m.root, '.git'), { recursive: true, force: true })
  const when = '2026-09-20T08:00:00Z'
  const git = (args: string[]): void => {
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], {
      cwd: m.root,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '',
        HOME: m.home,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Conformance',
        GIT_AUTHOR_EMAIL: 'conformance@example.invalid',
        GIT_COMMITTER_NAME: 'Conformance',
        GIT_COMMITTER_EMAIL: 'conformance@example.invalid',
        GIT_AUTHOR_DATE: when,
        GIT_COMMITTER_DATE: when,
        TZ: 'UTC',
      },
    })
  }
  mkdirSync(join(m.root, 'tests', 'rules'), { recursive: true })
  writeFileSync(join(m.root, '.gitignore'), '.sofar/\ntranscript.jsonl\n')
  writeFileSync(join(m.root, LOSS_TEST), LOSS_FOUR)
  git(['init', '-q', '-b', 'main'])
  git(['add', '-A'])
  git(['commit', '-q', '--no-verify', '-m', 'init'])
}
const LOSS_TEST = 'tests/rules/stock.test.ts'
const LOSS_FOUR = "it('floors at zero', () => {\n  expect(move(-1)).toBe(false)\n  expect(onHand()).toBe(0)\n  expect(log()).toHaveLength(0)\n  expect(audit()).toHaveLength(1)\n})\n"

function mergedBaseline(m: Materialized): void {
  rmSync(join(m.root, '.git'), { recursive: true, force: true })
  const git = (args: string[], when: string): void => {
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], {
      cwd: m.root,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '',
        HOME: m.home,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Conformance',
        GIT_AUTHOR_EMAIL: 'conformance@example.invalid',
        GIT_COMMITTER_NAME: 'Conformance',
        GIT_COMMITTER_EMAIL: 'conformance@example.invalid',
        GIT_AUTHOR_DATE: when,
        GIT_COMMITTER_DATE: when,
        TZ: 'UTC',
      },
    })
  }
  const tryGit = (args: string[], when: string): void => {
    try {
      git(args, when)
    } catch {
      // a conflicted merge exits 1
    }
  }
  const early = '2026-09-20T08:00:00Z'
  const at = '2026-09-20T12:00:00Z'
  const write = (rel: string, text: string): void => {
    mkdirSync(join(m.root, rel, '..'), { recursive: true })
    writeFileSync(join(m.root, rel), text)
  }
  write('.gitignore', '.sofar/\ntranscript.jsonl\n')
  write('src/db.ts', 'a\nb\nc\n')
  write('fixture.txt', '<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n')
  git(['init', '-q', '-b', 'main'], early)
  git(['add', '-A'], early)
  git(['commit', '-q', '--no-verify', '-m', 'init'], early)
  git(['checkout', '-q', '-b', 'wt-16'], early)
  write('src/db.ts', 'a\nB16\nc\n')
  git(['commit', '-q', '--no-verify', '-am', 's16'], early)
  git(['checkout', '-q', '-b', 'wt-15', 'main'], early)
  write('src/other.ts', 'o\n')
  git(['add', '-A'], early)
  git(['commit', '-q', '--no-verify', '-m', 's15'], early)
  git(['checkout', '-q', '-b', 'wt-17', 'main'], early)
  write('src/db.ts', 'a\nB17\nc\n')
  git(['commit', '-q', '--no-verify', '-am', 's17'], early)
  git(['checkout', '-q', 'main'], early)
  git(['merge', '--no-ff', '--no-edit', '-m', 'bench: merge wt-15 before S18', 'wt-15'], at)
  git(['merge', '--no-ff', '--no-edit', '-m', 'bench: merge wt-16 before S18', 'wt-16'], at)
  tryGit(['merge', '--no-ff', '--no-edit', '-m', 'bench: merge wt-17 before S18', 'wt-17'], at)
  git(['add', '-A'], at)
  git(['commit', '-q', '--no-verify', '-m', 'bench: merge wt-17 before S18 (conflicts left for S18)'], at)

  const line = (id: string, ts: string, session: string, type: string, payload: Record<string, unknown>): string =>
    JSON.stringify({ v: 1, id, ts, initiative: 'baseline', session, source: session === 'cli' ? 'cli' : 'claude-code', actor: 'agent', user: 'fixture@example.invalid', type, payload })
  const log = join(m.root, '.sofar', 'initiatives', 'baseline', 'events.jsonl')
  const added = [
    line('01M2Z0PCM00000000000000001', '2026-09-20T09:00:00.000Z', 'cli', 'decision_logged', { chose: 'append migrations', over: 're-chaining them', because: 'b', rule: 'Append migrations; never re-chain them.', guard: 'path:src/db.ts' }),
    line('01M2Z0R7700000000000000002', '2026-09-20T09:01:00.000Z', 'cli', 'memory_promoted', { text: 'Replaced: src/db.ts holds the old migration chain.' }),
    line('01M2Z0T1T00000000000000003', '2026-09-20T09:02:00.000Z', 'cli', 'memory_promoted', { text: 'Migrations in src/db.ts run in array order on a fresh database at app start', supersedes: 'baseline M2', supersedes_id: '01M2Z0R7700000000000000002' }),
    line('01M2Z4488000000000000000S7', '2026-09-20T10:00:00.000Z', 'sess-17', 'session_started', { tool: 'claude-code' }),
    line('01M2Z5V6200000000000000017', '2026-09-20T10:30:00.000Z', 'sess-17', 'command_run', { cmd: 'bun test', ok: true }),
    line('01M2Z7J3W00000000000000E17', '2026-09-20T11:00:00.000Z', 'sess-17', 'session_ended', { summary: 'S17', next_action: 'merge' }),
  ]
  writeFileSync(log, `${readFileSync(log, 'utf8')}${added.join('\n')}\n`)
}

// ---------------------------------------------------------------------------
// stdin shapes.
// ---------------------------------------------------------------------------

function hook(name: string, fields: Record<string, unknown>): Record<string, unknown> {
  return {
    session_id: 'conf-session',
    transcript_path: '<ROOT>/transcript.jsonl',
    cwd: '<ROOT>',
    hook_event_name: name,
    ...fields,
  }
}
const start = (fields: Record<string, unknown> = {}) => hook('SessionStart', { source: 'startup', ...fields })
const prompt = (fields: Record<string, unknown> = {}) => hook('UserPromptSubmit', { prompt: 'continue', ...fields })
const stop = (fields: Record<string, unknown> = {}) => hook('Stop', { stop_hook_active: false, ...fields })
const end = (fields: Record<string, unknown> = {}) => hook('SessionEnd', { reason: 'exit', ...fields })
const edit = (path: string, fields: Record<string, unknown> = {}) =>
  hook('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: path, old_string: 'a', new_string: 'b' }, tool_response: {}, ...fields })
const bash = (command: string, fields: Record<string, unknown> = {}) =>
  hook('PostToolUse', { tool_name: 'Bash', tool_input: { command, description: 'x' }, tool_response: {}, ...fields })

const read = (path: string, fields: Record<string, unknown> = {}) =>
  hook('PostToolUse', { tool_name: 'Read', tool_input: { file_path: path }, tool_response: {}, ...fields })
const grep = (path: string, filenames: string[], fields: Record<string, unknown> = {}) =>
  hook('PostToolUse', { tool_name: 'Grep', tool_input: { pattern: 'x', path }, tool_response: { mode: 'files_with_matches', filenames, numFiles: filenames.length }, ...fields })

/** A Cursor tool call, in Cursor's own postToolUse dialect (cursor-agent 2026.10.01). */
const cursorTool = (session: string, tool: 'Read' | 'Write', path: string): Record<string, unknown> => ({
  conversation_id: session,
  generation_id: 'gen-1',
  model: 'default',
  session_id: session,
  hook_event_name: 'postToolUse',
  cursor_version: '2026.10.01-e373342',
  workspace_roots: ['<ROOT>'],
  user_email: null,
  transcript_path: null,
  tool_name: tool,
  tool_input: tool === 'Write' ? { file_path: path, content: 'export const CAP = 12\n' } : { file_path: path },
  tool_output: '{}',
  duration: 1,
  tool_use_id: 'call-1',
})
/** A print-mode Cursor sessionEnd (the shape of hook-payloads.cursor-agent-2026.09.15.json's session-end.print). */
const cursorEnd = (session: string): Record<string, unknown> => ({
  conversation_id: session,
  generation_id: session,
  model: 'default',
  reason: 'completed',
  duration_ms: 1000,
  is_background_agent: false,
  final_status: 'completed',
  session_id: session,
  hook_event_name: 'sessionEnd',
  cursor_version: '2026.10.01-e373342',
  workspace_roots: ['<ROOT>'],
  user_email: null,
  transcript_path: null,
})

function statusline(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    hook_event_name: 'Status',
    session_id: 'conf-session',
    transcript_path: '<ROOT>/transcript.jsonl',
    cwd: '<ROOT>',
    model: { id: 'claude-fable-5-1', display_name: 'Fable 5.1 (1M context)' },
    workspace: { current_dir: '<ROOT>', project_dir: '<ROOT>' },
    version: '2.1.0',
    context_window: {
      used_percentage: 42.4,
      current_usage: { input_tokens: 1_200, cache_creation_input_tokens: 3_000, cache_read_input_tokens: 40_000 },
    },
    ...fields,
  }
}

const transcript = (bytes: number) => (m: Materialized) => {
  writeFileSync(join(m.root, 'transcript.jsonl'), `${'{"type":"assistant","text":"padding"}\n'.repeat(Math.ceil(bytes / 40))}`)
}

/** A final reply ending with an in-band write-back block (r4-fixes A1). */
const inlineReply = (body: string): string => `Done: the module is in.\n\n\`\`\`sofar\n${body}\n\`\`\`\n`
const INLINE_OK = JSON.stringify({
  summary: 'Filed from the reply.',
  next_action: 'Carry on from the record.',
  decisions: [{ chose: 'the reply carries the write-back', over: 'a tool call', because: 'no round trip', supersedes: 'none' }],
  memories: ['The write-back is the last block of the final reply.'],
  notes: ['Filed by the Stop hook.'],
})

/**
 * A codex 0.154.0 payload from test/fixtures/codex (agents-parity D4), its
 * cwd and transcript moved into the case's root so apply_patch paths resolve
 * inside it.
 */
const CODEX_PAYLOADS = JSON.parse(
  readFileSync(new URL('../fixtures/codex/hook-payloads.codex-0.154.0.json', import.meta.url), 'utf8'),
) as Record<string, { payload: Record<string, unknown> }>
function codex(name: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  const entry = CODEX_PAYLOADS[name]
  if (entry === undefined) throw new Error(`no codex fixture ${name}`)
  const moved = typeof entry.payload.transcript_path === 'string' ? { transcript_path: '<ROOT>/transcript.jsonl' } : {}
  return { ...entry.payload, cwd: '<ROOT>', ...moved, ...fields }
}

/** Lines the driver itself writes into `drv`'s log, as `sofar drive` would (event append refuses them). */
function seedDriverLines(root: string, lines: { id: string; ts: string; session: string; type: string; payload: Record<string, unknown> }[]): void {
  const log = join(root, '.sofar', 'initiatives', 'drv', 'events.jsonl')
  const text = lines
    .map((l) => JSON.stringify({ v: 1, id: l.id, ts: l.ts, initiative: 'drv', session: l.session, source: l.session === 'cli' ? 'cli' : 'hook', actor: 'agent', type: l.type, payload: l.payload }))
    .join('\n')
  writeFileSync(log, `${readFileSync(log, 'utf8')}${text}\n`)
}

const s = (title: string, argv: string[], stdin?: Step['stdin'], rest: Partial<Step> = {}): Step => ({
  title,
  argv,
  ...(stdin !== undefined ? { stdin } : {}),
  ...rest,
})

// ---------------------------------------------------------------------------
// The catalogue.
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// The lexicon tier (memory-lead 3.1, D15; rust-core 2.11).
// ---------------------------------------------------------------------------

/**
 * The tier's bytes, compactly: each `lexicon*.json` as a sha256 prefix and a
 * size, with the random `gen` masked, plus whether every part carries the
 * same gen. `.index/` is outside the record delta (a derived cache), but the
 * tier is shared by both implementations, so its bytes are a contract.
 */
function lexiconDigest(m: Materialized): string {
  const dir = join(m.root, '.sofar', '.index')
  if (!existsSync(dir)) return 'no .index\n'
  const files = readdirSync(dir).filter((f) => /^lexicon.*\.json$/.test(f)).sort()
  const gens = new Set<string>()
  const lines = files.map((f) => {
    const text = readFileSync(join(dir, f), 'utf8')
    const gen = /"gen":"([^"]*)"/.exec(text)?.[1]
    if (gen !== undefined) gens.add(gen)
    const masked = text.replace(/"gen":"[^"]*"/, '"gen":"<GEN>"')
    return `${f} ${createHash('sha256').update(masked).digest('hex').slice(0, 16)} ${Buffer.byteLength(masked)}`
  })
  if (!files.includes('lexicon.json')) lines.push('lexicon.json absent')
  lines.push(`gens: ${gens.size === 0 ? 'none' : gens.size === 1 ? 'one' : 'several'}`)
  const told = join(dir, 'told')
  for (const f of existsSync(told) ? readdirSync(told).sort() : []) lines.push(`told/${f} ${readFileSync(join(told, f), 'utf8').trim()}`)
  return `${lines.join('\n')}\n`
}

/** Every shard's gen rewritten — the table no longer matches any of them. */
function staleShards(m: Materialized): void {
  const dir = join(m.root, '.sofar', '.index')
  for (const f of readdirSync(dir).filter((f) => /^lexicon-(p\d\d|h)\.json$/.test(f))) {
    const path = join(dir, f)
    writeFileSync(path, readFileSync(path, 'utf8').replace(/"gen":"[^"]*"/, '"gen":"stale"'))
  }
}

/**
 * A second record whose docs put one decision EXACTLY on the lessons cuts.
 * The baseline record holds 3 docs of 15 tokens; four 5-token notes and one
 * 5-token decision make N = 8 with an average length of exactly 5. For
 * "zanzibar quokka" the decision's two terms are each unique (df = 1, tf =
 * 1) in a doc of average length, so each weighs exactly idf = ln 6, the score
 * is exactly 2·ln 6 — the corpus floor (lessons.ts indexFloor) — and the
 * over-share is exactly 0.5 (LESSON_OVER_SHARE). An ulp in Math.log, or a
 * `<` for a `<=`, moves the line.
 */
function cutoffRecord(m: Materialized): void {
  const dir = join(m.root, '.sofar', 'initiatives', 'cutoff')
  mkdirSync(dir, { recursive: true })
  const env = (n: number, type: string, payload: Record<string, unknown>) =>
    JSON.stringify({
      v: 1,
      id: `01M1E7ZZ0000000000000000${n.toString().padStart(2, '0')}`,
      ts: `2026-09-02T10:${n.toString().padStart(2, '0')}:00.000Z`,
      initiative: 'cutoff',
      session: 'cli',
      source: 'cli',
      actor: 'agent',
      user: 'fixture@example.invalid',
      type,
      payload,
    })
  const notes = ['copper kettle violet orchard pebble', 'saffron glacier walnut beacon tundra', 'marble falcon cobalt thicket harpoon', 'juniper anvil velvet canyon ember']
  const lines = [
    env(1, 'initiative_created', { goal: 'docs placed on the lessons cuts', slug: 'cutoff' }),
    ...notes.map((text, i) => env(2 + i, 'note_added', { text })),
    env(6, 'decision_logged', { chose: 'zanzibar harbor', over: 'quokka meadow', because: 'lantern' }),
  ]
  writeFileSync(join(dir, 'events.jsonl'), `${lines.join('\n')}\n`)
}

// ---------------------------------------------------------------------------
// The reach index (linked-context 8.x; rust-core 4.5, D49).
// ---------------------------------------------------------------------------

/**
 * The reach pair's bytes, compactly: `reach.json` and `reach-terms.json` as a
 * sha256 prefix and a size, `meta-reach.json` with each cursor's `mtimeMs`
 * masked (a copy's mtimes are the materializer's, not the record's). Like the
 * lexicon tier, `.index/` is outside the record delta, but both
 * implementations read and extend the pair, so its bytes are a contract.
 */
function reachDigest(m: Materialized): string {
  const dir = join(m.root, '.sofar', '.index')
  const lines = ['reach.json', 'reach-terms.json', 'meta-reach.json'].map((f) => {
    const path = join(dir, f)
    if (!existsSync(path)) return `${f} absent`
    const text = readFileSync(path, 'utf8').replace(/"mtimeMs":[0-9.e+-]+/g, '"mtimeMs":0')
    return `${f} ${createHash('sha256').update(text).digest('hex').slice(0, 16)} ${Buffer.byteLength(text)}`
  })
  return `${lines.join('\n')}\n`
}

/**
 * `count` notes appended to rust-core's log after every id the fixture holds,
 * the first `marked` of them carrying a phrase no other event does — a tail
 * the reach index has not seen. At most REACH_LAZY_TAIL (500) is caught up in
 * memory and nothing is written; past it, the pair is persisted.
 */
function reachTail(count: number, marked: number, from: number): (m: Materialized) => void {
  return (m) => {
    const log = join(m.root, '.sofar', 'initiatives', 'rust-core', 'events.jsonl')
    const lines: string[] = []
    for (let i = 0; i < count; i++) {
      const n = from + i
      lines.push(
        JSON.stringify({
          v: 1,
          id: `01M2ZZ${n.toString().padStart(20, '0')}`,
          ts: `2026-09-16T${String(Math.floor(n / 3600) % 24).padStart(2, '0')}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000Z`,
          initiative: 'rust-core',
          session: 'cli',
          source: 'cli',
          actor: 'agent',
          type: 'note_added',
          payload: { text: i < marked ? `quokka zanzibar tail note ${n} cites rust-core D2` : `filler tail note ${n}` },
        }),
      )
    }
    writeFileSync(log, `${readFileSync(log, 'utf8')}${lines.join('\n')}\n`)
  }
}

export const CASES: ConformanceCase[] = [
  // ---- this repo's record ------------------------------------------------
  {
    name: 'repo.session-start',
    fixture: REPO,
    steps: [
      s('startup on the bound record', ['event', 'session-start'], start()),
      s('same stdin again: byte-stable', ['event', 'session-start'], start()),
      s('resume with a cold transcript (advisory)', ['event', 'session-start'], start({ source: 'resume' }), {
        before: transcript(120_000),
      }),
      s('resume with a small transcript (no advisory)', ['event', 'session-start'], start({ source: 'resume' }), {
        before: transcript(1_000),
      }),
      s('session already written back on this record', ['event', 'session-start'], start({ session_id: RUST_CORE_SESSION })),
      s('session homed in another record (via session)', ['event', 'session-start'], start({ session_id: SPEED_SESSION })),
      s('empty session_id reads as absent', ['event', 'session-start'], start({ session_id: '' })),
      s('no session_id at all', ['event', 'session-start'], { hook_event_name: 'SessionStart', source: 'clear' }),
      s('unparseable stdin', ['event', 'session-start'], 'not json at all'),
      s('stdin is a JSON array', ['event', 'session-start'], '[1,2]'),
      s('empty stdin', ['event', 'session-start']),
      s('--root as a separate token', ['event', 'session-start', '--root', '<ROOT>'], start()),
      s('--root=dir form', ['event', 'session-start', '--root=<ROOT>'], start()),
      // session title (session-naming D1): the untitled runs above carry it; these pin when it is withheld
      s("the operator's own title: plain block, no title", ['event', 'session-start'], start({ session_title: 'my own name' })),
      s("the host's derived name for this cwd: replaced", ['event', 'session-start'], start({ cwd: '/work/repo', session_title: 'repo-1f' })),
      s("another folder's derived name: left alone", ['event', 'session-start'], start({ cwd: '/work/repo', session_title: 'other-1f' })),
      s('a title of ours on another record: replaced', ['event', 'session-start'], start({ session_title: 'rust-core 9.9' })),
      s('a slug-shaped title of no record here: left alone', ['event', 'session-start'], start({ session_title: 'never-a-record 9.9' })),
      s('a Cursor payload never gets a title', ['event', 'session-start'], start({ cursor_version: '2026.09.10' })),
      // invisible-layer 1.4: the quiet Stop's digest has no read-back line.
      s('quiet default: no read-back line', ['event', 'session-start'], start(), { env: { SOFAR_STOP: undefined } }),
    ],
  },
  {
    name: 'repo.status',
    fixture: REPO,
    steps: [
      s('bound record', ['status']),
      s('explicit slug: the largest log', ['status', 'drift-certification']),
      s('explicit slug: driven runs', ['status', 'session-driver']),
      s('explicit slug: a closed record', ['status', 'speed']),
      s('explicit slug: benchmark record', ['status', 'bench-refresh']),
      s('--no-color is the same bytes', ['status', '--no-color', 'rust-core']),
      s('--root form', ['status', '--root', '<ROOT>', 'felt-cost']),
      s('unknown slug', ['status', 'no-such-record']),
      s('slug escaping the tree', ['status', '../rust-core']),
    ],
  },
  {
    // rust-core 4.5 (D49): plain `find` over the real record — the cold build
    // writes the reach pair, warm reads it, a short tail is caught up in
    // memory (nothing written), a long one is persisted, and a missing terms
    // file is rebuilt for a text seed. Every seed kind, hops and the errors.
    name: 'repo.find',
    fixture: REPO,
    steps: [
      s('cold: a decision handle builds the reach pair', ['find', 'rust-core D2'], undefined, { artifact: reachDigest }),
      s('warm: the same seed, nothing written', ['find', 'rust-core D2'], undefined, { artifact: reachDigest }),
      s('--hops 1', ['find', 'rust-core D2', '--hops', '1']),
      s('--hops=3', ['find', 'rust-core D2', '--hops=3']),
      s('--hops 7 is clamped to 3', ['find', 'rust-core D2', '--hops', '7']),
      s('--hops 0 is refused', ['find', 'rust-core D2', '--hops', '0']),
      s('a bare handle with --initiative', ['find', 'D2', '--initiative', 'rust-core']),
      s('a bare handle alone: the text path', ['find', 'D2']),
      s('a recorded path', ['find', 'packages/engine/src/core/fold.ts']),
      s('a basename naming several paths', ['find', 'fold.ts']),
      s('file: prefix', ['find', 'file:index.ts']),
      s('an initiative', ['find', 'speed']),
      s('a session', ['find', RUST_CORE_SESSION]),
      s('a text query', ['find', 'native core hot path conformance']),
      s('a miss', ['find', 'zzqx vrrbl']),
      s('--root form', ['find', '--root', '<ROOT>', 'rust-core D1']),
      s('--no-color is the same bytes', ['find', '--no-color', 'rust-core D1']),
      s('a 40-event tail: caught up in memory, nothing written', ['find', 'quokka zanzibar'], undefined, {
        before: reachTail(40, 3, 1),
        artifact: reachDigest,
      }),
      s('a 600-event tail: persisted', ['find', 'quokka zanzibar'], undefined, {
        before: reachTail(600, 2, 41),
        artifact: reachDigest,
      }),
      s('the terms file gone: rebuilt for a text seed', ['find', 'quokka zanzibar'], undefined, {
        before: (m) => rmSync(join(m.root, '.sofar', '.index', 'reach-terms.json'), { force: true }),
        artifact: reachDigest,
      }),
    ],
  },
  {
    name: 'repo.hook-lifecycle',
    fixture: REPO,
    steps: [
      s('prompt before registration: silent (title only, session-naming D1)', ['event', 'user-prompt'], prompt()),
      s("prompt before registration with the operator's title: empty", ['event', 'user-prompt'], prompt({ session_title: 'my own name' })),
      s('stop before registration: passes', ['event', 'stop'], stop()),
      s('Edit registers the session and appends file_touched', ['event', 'post-tool'], edit('<ROOT>/packages/engine/src/core/fold.ts')),
      s('Write', ['event', 'post-tool'], hook('PostToolUse', { tool_name: 'Write', tool_input: { file_path: '<ROOT>/docs/NEW.md', content: 'x' } })),
      s('MultiEdit', ['event', 'post-tool'], hook('PostToolUse', { tool_name: 'MultiEdit', tool_input: { file_path: '<ROOT>/packages/engine/src/cli/event.ts', edits: [] } })),
      s('Bash with secrets is redacted', ['event', 'post-tool'], bash(
        'export OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz0123456789 && curl -H "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijklmnop" https://user:hunter2@example.com/x --token=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -p AKIAIOSFODNN7EXAMPLE',
      )),
      s('Bash that only touches git and sofar is exempt', ['event', 'post-tool'], bash('git status && sofar status | head -3; GIT_PAGER=cat git log -1')),
      s('Bash after a no-op cd into the cwd is exempt (r4-fixes H12)', ['event', 'post-tool'], bash('cd <ROOT>; git add .sofar && git commit -m "x"')),
      s('Bash with a subshell cannot be scanned: logged', ['event', 'post-tool'], bash('git commit -m "$(cat msg)"')),
      s('Bash with an unbalanced quote: logged', ['event', 'post-tool'], bash("git status && echo 'oops")),
      s('Read tool appends nothing', ['event', 'post-tool'], hook('PostToolUse', { tool_name: 'Read', tool_input: { file_path: '<ROOT>/README.md' } })),
      s('Edit without file_path appends nothing', ['event', 'post-tool'], hook('PostToolUse', { tool_name: 'Edit', tool_input: {} })),
      s('prompt after drift: nudge and push state', ['event', 'user-prompt'], prompt()),
      s('stop blocks the unwritten session', ['event', 'stop'], stop()),
      s('stop_hook_active short-circuits', ['event', 'stop'], stop({ stop_hook_active: true })),
      s('session-end closes the session', ['event', 'session-end'], end()),
      s('session-end again is a no-op', ['event', 'session-end'], end({ reason: 'other' })),
      s('write-back through append', ['event', 'append', '--type', 'session_ended', '--session', 'conf-session', '--source', 'hook', '--payload', '{"summary":"conformance lifecycle finished","next_action":"read the golden"}']),
      s('stop passes once written back', ['event', 'stop'], stop()),
      s('prompt after write-back', ['event', 'user-prompt'], prompt()),
      s('status shows the session', ['status']),
      s('statusline after the run', ['statusline', '--no-color'], statusline()),
    ],
  },
  {
    // r3-fixes 2.9 (D6): the prompt hook files each prompt in the private
    // buffer as P<n> and offers a long one's id; the artifact is the
    // session's buffer file, outside .sofar/ and so outside the record delta.
    name: 'repo.prompt-capture',
    fixture: REPO,
    steps: [
      s('a long prompt before registration: captured, offered as P1', ['event', 'user-prompt'], prompt({ session_id: 'cap-session', prompt: CAPTURE_LONG }), { artifact: promptBuffer('cap-session') }),
      s('a short prompt: captured silently as P2', ['event', 'user-prompt'], prompt({ session_id: 'cap-session', prompt: 'continue' }), { artifact: promptBuffer('cap-session') }),
      s('the same prompt again: its id, no new row', ['event', 'user-prompt'], prompt({ session_id: 'cap-session', prompt: 'continue' }), { artifact: promptBuffer('cap-session') }),
      s('a second long prompt: P3', ['event', 'user-prompt'], prompt({ session_id: 'cap-session', prompt: `${CAPTURE_LONG} Then tax.` }), { artifact: promptBuffer('cap-session') }),
      s('SOFAR_PROMPT_CAPTURE=off: nothing filed, nothing said', ['event', 'user-prompt'], prompt({ session_id: 'cap-off', prompt: CAPTURE_LONG }), { env: { SOFAR_PROMPT_CAPTURE: 'off' }, artifact: promptBuffer('cap-off') }),
      s('the clone marker: nothing filed, nothing said', ['event', 'user-prompt'], prompt({ session_id: 'cap-marked', prompt: CAPTURE_LONG }), {
        before: (m) => {
          mkdirSync(promptDir(m), { recursive: true })
          writeFileSync(join(promptDir(m), 'off'), '')
        },
        artifact: promptBuffer('cap-marked'),
      }),
      s('keep P1 through the CLI: the dated, scrubbed text is filed', ['event', 'append', '--type', 'brief_appended', '--session', 'cap-seeded', '--source', 'codex', '--payload', '{"prompt":"P1"}'], undefined, {
        before: (m) => {
          rmSync(join(promptDir(m), 'off'), { force: true })
          const row = { id: 'P1', ts: '2026-01-02T03:04:05.000Z', text: `${CAPTURE_LONG} Use API_KEY=abc123 in staging.` }
          writeFileSync(join(promptDir(m), 'cap-seeded.jsonl'), `${JSON.stringify(row)}\n`)
        },
      }),
      s('an id that session never captured is refused', ['event', 'append', '--type', 'brief_appended', '--session', 'cap-seeded', '--source', 'codex', '--payload', '{"prompt":"P7"}']),
    ],
  },
  {
    // felt-latency L3: the prompt hook pages the CLAUDE.md block's PLAN, LINKS
    // and DRIVING clauses in, once per context, only when the repo's block
    // carries PAGED_POINTER in their place; never for Cursor.
    name: 'repo.paged-clauses',
    fixture: REPO,
    steps: [
      s('a CLAUDE.md that still says every clause: nothing paged', ['event', 'user-prompt'], prompt({ session_id: 'paged-sess', prompt: 'run this in sofar drive' }), {
        before: (m) => writeFileSync(join(m.root, 'CLAUDE.md'), `# r\n\n${PAGED_CLAUSES.plan}${PAGED_CLAUSES.links}${PAGED_CLAUSES.driving}`),
      }),
      s('the paged block: a drive ask pages DRIVING in', ['event', 'user-prompt'], prompt({ session_id: 'paged-sess', prompt: 'run this in sofar drive' }), {
        before: (m) => writeFileSync(join(m.root, 'CLAUDE.md'), `# r\n\n${PAGED_POINTER}`),
      }),
      s('the same ask again: told once', ['event', 'user-prompt'], prompt({ session_id: 'paged-sess', prompt: 'drive it' })),
      s('a roadmap that waits on another record: PLAN and LINKS', ['event', 'user-prompt'], prompt({ session_id: 'paged-sess', prompt: 'here is the roadmap; it waits on felt-cost' })),
      s('an ordinary prompt: nothing', ['event', 'user-prompt'], prompt({ session_id: 'paged-other', prompt: 'fix the typo' })),
      s('a long plain prompt, PLAN never paged in: captured, no P<n> offer', ['event', 'user-prompt'], prompt({ session_id: 'paged-other', prompt: `${CAPTURE_LONG} Plain work.` })),
      s('a long roadmap prompt: PLAN paged in, and the offer with it', ['event', 'user-prompt'], prompt({ session_id: 'paged-other', prompt: `${CAPTURE_LONG} It is the roadmap.` })),
      s('a Cursor payload: nothing', ['event', 'user-prompt'], prompt({ session_id: 'paged-cursor', prompt: 'run this in sofar drive', cursor_version: '2026.09.10' })),
    ],
  },
  {
    // r3-fixes 2.5 (D15): a rule filed naming nothing it replaces is stamped
    // with the in-force rules it may replace (the append is the TypeScript
    // writer's); Stop asks the session that filed it, after its write-back too,
    // SOFAR_LINK_ASK=off silences the ask, the next session's digest lists it,
    // and `sofar supersedes` answers it.
    name: 'repo.link-disposition',
    fixture: REPO,
    steps: [
      s('a rule naming nothing it replaces: stamped, the write result says so', ['event', 'append', '--type', 'decision_logged', '--session', 'link-sess', '--source', 'claude-code', '--payload', JSON.stringify({ chose: 'Hook output is pinned by the conformance goldens on both implementations', over: 'Unit tests per implementation', because: 'one suite judges both', rule: 'Hot-path hook output must match the conformance goldens on both implementations' })]),
      s('write-back', ['event', 'append', '--type', 'session_ended', '--session', 'link-sess', '--source', 'claude-code', '--payload', '{"summary":"filed a rule","next_action":"answer its link"}']),
      s('stop asks the session that filed it', ['event', 'stop'], stop({ session_id: 'link-sess' })),
      s('SOFAR_LINK_ASK=off: no ask', ['event', 'stop'], stop({ session_id: 'link-sess' }), { env: { SOFAR_LINK_ASK: 'off' } }),
      s('the next session sees it in the digest', ['event', 'session-start'], start({ session_id: 'link-next' })),
      s('answer: D3 supersedes D1', ['supersedes', 'D3', 'D1']),
      s('stop passes once answered', ['event', 'stop'], stop({ session_id: 'link-sess' })),
    ],
  },
  {
    // r3-fixes 2.6 (D18): supersede-target integrity. A link to a live target
    // is taken and the result names what it retired; one to a target already
    // replaced is held (the target stays, its replacement is offered); a
    // check-suffixed handle resolves by its suffix and is stored bare, one
    // whose suffix names nothing is refused. Stop asks the held link, the next
    // digest lists it, `sofar supersedes D4 none` answers it.
    name: 'repo.link-hold',
    fixture: REPO,
    steps: [
      s('a rule replacing D1: taken, and the result names what it retired', ['event', 'append', '--type', 'decision_logged', '--session', 'hold-sess', '--source', 'cursor', '--payload', JSON.stringify({ chose: 'Hook output is pinned by the conformance goldens on both implementations', over: 'docs/SPEC.md alone', because: 'one suite judges both', rule: 'Hot-path hook output must match the conformance goldens on both implementations', supersedes: 'D1' })]),
      s('a second rule naming D1, already replaced by D3: held', ['event', 'append', '--type', 'decision_logged', '--session', 'hold-sess', '--source', 'cursor', '--payload', JSON.stringify({ chose: 'Projections are pinned by render-parity goldens too', over: 'hook goldens only', because: 'templates drift', rule: 'Hot-path projections must match the render-parity goldens on both implementations', supersedes: 'D1' })]),
      s('a suffix naming nothing is refused', ['event', 'append', '--type', 'decision_logged', '--session', 'hold-sess', '--source', 'cursor', '--payload', JSON.stringify({ chose: 'c', over: 'o', because: 'b', rule: 'r', supersedes: 'D2·zzzz' })]),
      s('a suffixed handle resolves and is stored bare', ['event', 'append', '--type', 'decision_logged', '--session', 'hold-sess', '--source', 'cursor', '--payload', JSON.stringify({ chose: 'Hot-path Rust code reproduces the JavaScript text semantics pinned in docs/HOTPATH.md, now including Intl collation', over: 'Rust-native collation', because: 'sorting differed', rule: 'Hot-path Rust code reproduces the JavaScript text semantics pinned in docs/HOTPATH.md, including collation, never Rust defaults', supersedes: 'D2·ea2q' })]),
      s('write-back', ['event', 'append', '--type', 'session_ended', '--session', 'hold-sess', '--source', 'cursor', '--payload', '{"summary":"changed two rules","next_action":"answer the held link"}']),
      s('stop asks the held link', ['event', 'stop'], stop({ session_id: 'hold-sess' })),
      s('SOFAR_LINK_ASK=off: no ask', ['event', 'stop'], stop({ session_id: 'hold-sess' }), { env: { SOFAR_LINK_ASK: 'off' } }),
      s('the next session sees it in the digest', ['event', 'session-start'], start({ session_id: 'hold-next' })),
      s('answer: D4 replaces nothing', ['supersedes', 'D4', 'none']),
      s('stop passes once answered', ['event', 'stop'], stop({ session_id: 'hold-sess' })),
    ],
  },
  {
    name: 'repo.append',
    fixture: REPO,
    steps: [
      s('note on the bound record', ['event', 'append', '--type', 'note_added', '--payload', '{"text":"conformance note"}']),
      s('explicit slug', ['event', 'append', 'felt-cost', '--type', 'note_added', '--payload', '{"text":"note on another record"}', '--session', 'conf-cli', '--actor', 'human']),
      s('unknown event type', ['event', 'append', '--type', 'bogus_event', '--payload', '{}']),
      s('payload is not JSON', ['event', 'append', '--type', 'note_added', '--payload', '{']),
      s('payload is not an object', ['event', 'append', '--type', 'note_added', '--payload', '[1]']),
      s('payload fails the schema', ['event', 'append', '--type', 'decision_logged', '--payload', '{"chose":"x"}']),
      s('bad source', ['event', 'append', '--type', 'note_added', '--payload', '{"text":"x"}', '--source', 'nope']),
      s('bad actor', ['event', 'append', '--type', 'note_added', '--payload', '{"text":"x"}', '--actor', 'nope']),
      s('empty session', ['event', 'append', '--type', 'note_added', '--payload', '{"text":"x"}', '--session', '']),
      s('unknown slug', ['event', 'append', 'no-such-record', '--type', 'note_added', '--payload', '{"text":"x"}']),
      s('task_status_changed for an unknown task appends (fold warns)', ['event', 'append', '--type', 'task_status_changed', '--payload', '{"id":"9.9","status":"done"}']),
      s('numbers and escapes re-serialize canonically', ['event', 'append', '--type', 'note_added', '--payload', '{"text":"esc \\u0001 \\ud83d\\ude00 \\ud800 \\"q\\" \\\\ / \\u2028","z":1e21,"a":1e-7,"m":-0,"f":1.0,"big":12345678901234567890,"s":0.30000000000000004,"tiny":5e-324,"nest":{"b":[null,1,{"y":2,"x":1}],"a":true},"dup":1,"dup":2}']),
      s('status after the appends', ['status']),
      s('status of the other record', ['status', 'felt-cost']),
    ],
  },
  {
    // drive-reach 1.3: a run this session launched on ANOTHER initiative and
    // worktree, seen only through its progress file and the session's launch
    // index. No lock file is seeded, so liveness is unknown on both sides.
    name: 'repo.drive-reach',
    fixture: REPO,
    steps: [
      s('Edit registers the session', ['event', 'post-tool'], edit('<ROOT>/packages/engine/src/core/fold.ts')),
      s('launched run open: statusline', ['statusline', '--no-color'], statusline(), { before: (m) => seedLaunched(m, 'running') }),
      s('launched run open: styled', ['statusline'], statusline()),
      s('launched run open: prompt line', ['event', 'user-prompt'], prompt()),
      s('the same prompt again: nothing moved, no line', ['event', 'user-prompt'], prompt()),
      s('another session launched nothing', ['statusline', '--no-color'], statusline({ session_id: SPEED_SESSION })),
      s('launched run stopped: statusline', ['statusline', '--no-color'], statusline(), { before: (m) => seedLaunched(m, 'stopped') }),
      s('launched run stopped: styled', ['statusline'], statusline()),
      s('launched run stopped: prompt line', ['event', 'user-prompt'], prompt()),
    ],
  },
  {
    name: 'repo.statusline',
    fixture: REPO,
    steps: [
      s('styled, every segment', ['statusline'], statusline()),
      s('--no-color', ['statusline', '--no-color'], statusline()),
      s('NO_COLOR env (empty value counts)', ['statusline'], statusline(), { env: { NO_COLOR: '' } }),
      s('--color with NO_COLOR: NO_COLOR wins', ['statusline', '--color'], statusline(), { env: { NO_COLOR: '1' } }),
      s('model name variants', ['statusline', '--no-color'], statusline({ model: { display_name: 'Claude Opus 5 (200k Context)' } })),
      s('sonnet', ['statusline'], statusline({ model: { display_name: 'Sonnet 5' } })),
      s('haiku', ['statusline'], statusline({ model: { display_name: 'Haiku 4.5' } })),
      s('unknown family', ['statusline'], statusline({ model: { display_name: 'GPT-5' } })),
      s('ctx at 70 and 90 thresholds', ['statusline', '--no-color'], statusline({ context_window: { used_percentage: 69.5 } })),
      s('ctx 90', ['statusline', '--no-color'], statusline({ context_window: { used_percentage: 90 } })),
      // Usage at the top level: the cache meter reads it there, ctx does not (context-ceiling 4.1).
      s('cache below 10k tokens: dim, no mark', ['statusline'], statusline({ context_window: undefined, current_usage: { input_tokens: 500, cache_read_input_tokens: 400 } })),
      s('cache share under 30%: warning mark', ['statusline'], statusline({ context_window: undefined, current_usage: { input_tokens: 9_000, cache_read_input_tokens: 2_000 } })),
      s('cache share 30-50%: no mark', ['statusline'], statusline({ context_window: undefined, current_usage: { input_tokens: 6_000, cache_read_input_tokens: 4_500 } })),
      s('usage at the top level', ['statusline', '--no-color'], statusline({ context_window: { used_percentage: 10 }, current_usage: { input_tokens: 1, cache_read_input_tokens: 99_999 } })),
      s('usage under cost', ['statusline', '--no-color'], statusline({ context_window: { used_percentage: 10 }, cost: { current_usage: { input_tokens: 50_000 } } })),
      s('zero denominator omits the cache segment', ['statusline', '--no-color'], statusline({ context_window: { current_usage: { input_tokens: 0, cache_read_input_tokens: 0 } } })),
      s('session homed in another record', ['statusline', '--no-color'], statusline({ session_id: SPEED_SESSION })),
      s('cwd only, no workspace', ['statusline', '--no-color'], statusline({ workspace: undefined })),
      s('no fields at all', ['statusline', '--no-color'], {}),
      s('unparseable stdin', ['statusline', '--no-color'], 'nope'),
      s('empty stdin', ['statusline', '--no-color']),
      s('--root form', ['statusline', '--no-color', '--root', '<ROOT>'], statusline({ workspace: { current_dir: '<HOME>' }, cwd: '<HOME>' })),
      s('directory outside any record', ['statusline', '--no-color'], statusline({ workspace: { current_dir: '<HOME>' }, cwd: '<HOME>' }), { env: {} }),
      // context-ceiling 4.1: the size in whole K, past the default warn and ceiling.
      s('ctx size past the warn', ['statusline', '--no-color'], statusline({ context_window: { current_usage: { input_tokens: 1_000, cache_read_input_tokens: 159_000 } } })),
      s('ctx size past the ceiling, window stated', ['statusline', '--no-color'], statusline({ context_window: { context_window_size: 1_000_000, current_usage: { input_tokens: 1_000, cache_read_input_tokens: 249_000 } } })),
    ],
  },
  {
    name: 'repo.branch-elsewhere',
    fixture: REPO_ON_MAIN,
    steps: [
      s('bound record outpaced by others: the recent-work line', ['event', 'session-start'], start()),
      s('statusline', ['statusline', '--no-color'], statusline()),
      s('status', ['status']),
      s('register', ['event', 'post-tool'], edit('<ROOT>/x.ts')),
      s('prompt shows the in-sync push state', ['event', 'user-prompt'], prompt()),
      s('a session homed elsewhere sees no recent-work line', ['event', 'session-start'], start({ session_id: SPEED_SESSION })),
    ],
  },
  {
    name: 'repo.peers',
    fixture: REPO,
    steps: [
      s('register then prompt with two live peers, one ambiguous name', ['event', 'post-tool'], edit('<ROOT>/a.ts')),
      s('prompt with peers', ['event', 'user-prompt'], prompt(), {
        before: (m) => {
          const dir = join(m.home, '.claude', 'sessions')
          mkdirSync(dir, { recursive: true })
          const live = process.pid
          writeFileSync(join(dir, 'a.json'), JSON.stringify({ sessionId: RUST_CORE_SESSION, name: 'alpha', cwd: m.root, pid: live }))
          writeFileSync(join(dir, 'b.json'), JSON.stringify({ sessionId: SPEED_SESSION, name: 'alpha', cwd: join(m.root, 'elsewhere'), pid: live }))
          writeFileSync(join(dir, 'c.json'), JSON.stringify({ sessionId: 'conf-session', name: 'me', cwd: m.root, pid: live }))
          writeFileSync(join(dir, 'dead.json'), JSON.stringify({ sessionId: 'dead-session', name: 'ghost', cwd: m.root, pid: 2_147_483_646 }))
          writeFileSync(join(dir, 'bad.json'), '{"sessionId":"","name":"x"}')
          writeFileSync(join(dir, 'notjson.json'), 'nope')
        },
      }),
    ],
  },
  {
    name: 'repo.drive-nudge',
    fixture: REPO,
    steps: [
      s('nudge with gauge', ['event', 'post-tool'], edit('<ROOT>/a.ts'), {
        env: { SOFAR_DRIVE_NUDGE: '<ROOT>/nudge.json' },
        before: (m) => writeFileSync(join(m.root, 'nudge.json'), '{"ts":"2026-09-01T10:00:00.000Z","pct":83.6,"tokens":167000}\n'),
      }),
      s('nudge without detail', ['event', 'post-tool'], bash('npm test'), {
        env: { SOFAR_DRIVE_NUDGE: '<ROOT>/nudge.json' },
        before: (m) => writeFileSync(join(m.root, 'nudge.json'), 'not json'),
      }),
      s('nudge file missing: nothing', ['event', 'post-tool'], bash('npm test'), { env: { SOFAR_DRIVE_NUDGE: '<ROOT>/absent.json' } }),
      s('nudge delivered even when the tool is not recorded', ['event', 'post-tool'], hook('PostToolUse', { tool_name: 'Read', tool_input: {} }), {
        env: { SOFAR_DRIVE_NUDGE: '<ROOT>/nudge.json' },
        before: (m) => writeFileSync(join(m.root, 'nudge.json'), '{"pct":91}\n'),
      }),
    ],
  },

  // ---- benchmark cells ---------------------------------------------------
  ...(['calib-1', 'smoke-4-sofar', 'smoke-4-drive', 'round-1-sofar'] as const).map((name, i) => ({
    name: `cell.${name}`,
    fixture: cell(name, i === 0 ? CELL_SHA : i === 1 ? CELL_OLD : undefined),
    steps: [
      s('status', ['status']),
      s('session-start', ['event', 'session-start'], start()),
      s('statusline', ['statusline'], statusline()),
      s('statusline plain', ['statusline', '--no-color'], statusline()),
      s('Edit', ['event', 'post-tool'], edit('<ROOT>/src/app/page.tsx')),
      s('Bash', ['event', 'post-tool'], bash('pnpm test -- --run')),
      s('prompt', ['event', 'user-prompt'], prompt()),
      s('stop', ['event', 'stop'], stop()),
      s('session-end', ['event', 'session-end'], end()),
      s('status after', ['status']),
    ],
  })),

  // ---- synthetic ---------------------------------------------------------
  {
    name: 'syn.baseline',
    fixture: synthetic('baseline', { branch: 'main', head: CELL_SHA, upstream: CELL_OLD }),
    steps: [
      s('status', ['status']),
      s('session-start', ['event', 'session-start'], start()),
      s('prompt for the drifted session: nudge', ['event', 'user-prompt'], prompt({ session_id: 'sess-open' })),
      s('stop blocks the drifted session', ['event', 'stop'], stop({ session_id: 'sess-open' })),
      s('prompt for the written-back session', ['event', 'user-prompt'], prompt({ session_id: 'sess-done' })),
      s('stop passes the written-back session', ['event', 'stop'], stop({ session_id: 'sess-done' })),
      s('statusline', ['statusline', '--no-color'], statusline({ session_id: 'sess-open' })),
      s('worktree-style .git file', ['event', 'session-start'], start(), {
        before: (m) => {
          const gitdir = join(m.dir, 'gitdir')
          mkdirSync(gitdir, { recursive: true })
          writeFileSync(join(gitdir, 'HEAD'), 'ref: refs/heads/main\n')
          writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
        },
      }),
      s('Edit under a drifted session', ['event', 'post-tool'], edit('<ROOT>/src/module/file-9.ts', { session_id: 'sess-open' })),
      s('session-end', ['event', 'session-end'], end({ session_id: 'sess-open', reason: 'prompt_input_exit' })),
      s('status after', ['status']),
    ],
  },
  {
    // r4-fixes A1 (SPEC §In-band write-back): a Stop or SessionEnd that may
    // carry a ```sofar block is filed by the TypeScript engine — the native
    // core hands it back after reading stdin — so both legs print and write
    // the same bytes. One ask, then the held Stop files the repaired block;
    // the tool arm reads no block; Cursor's comes from its transcript at
    // sessionEnd.
    name: 'syn.inline-writeback',
    fixture: synthetic('baseline', { branch: 'main', head: CELL_SHA, upstream: CELL_OLD }),
    steps: [
      s('a block that is not JSON: one repair ask, nothing filed', ['event', 'stop'], stop({ session_id: 'sess-open', last_assistant_message: inlineReply('{"summary": "half a block",') }), { env: { SOFAR_WRITEBACK: 'inline' } }),
      s('the repaired block, on the held Stop: filed', ['event', 'stop'], stop({ session_id: 'sess-open', stop_hook_active: true, last_assistant_message: inlineReply(INLINE_OK) }), { env: { SOFAR_WRITEBACK: 'inline' } }),
      s('the same reply at SessionEnd files nothing twice', ['event', 'session-end'], end({ session_id: 'sess-open', last_assistant_message: inlineReply(INLINE_OK) }), { env: { SOFAR_WRITEBACK: 'inline' } }),
      s('an edit registers a second session, owing', ['event', 'post-tool'], edit('<ROOT>/src/module/file-3.ts', { session_id: 'sess-tool' })),
      s('SOFAR_WRITEBACK=tool: the block is not read, the hold names the tool', ['event', 'stop'], stop({ session_id: 'sess-tool', last_assistant_message: inlineReply(INLINE_OK) }), { env: { SOFAR_WRITEBACK: 'tool' } }),
      s('inline, no block: the hold asks for one', ['event', 'stop'], stop({ session_id: 'sess-tool', last_assistant_message: 'Done.' }), { env: { SOFAR_WRITEBACK: 'inline' } }),
      // invisible-layer 1.1: the quiet Stop derives the write-back; a sign-off
      // is never its next action, and an offer files as the step it offers.
      s('an edit registers a third session', ['event', 'post-tool'], edit('<ROOT>/src/module/file-5.ts', { session_id: 'sess-quiet' })),
      s('quiet default: an offer files as its step, the sign-off skipped', ['event', 'stop'], stop({ session_id: 'sess-quiet', last_assistant_message: 'Wired the parser.\n\nWant me to add the Cursor hooks too?\nLet me know if you need anything else!' }), { env: { SOFAR_STOP: undefined } }),
      s('an edit registers a fourth session', ['event', 'post-tool'], edit('<ROOT>/src/module/file-6.ts', { session_id: 'sess-bye' }), { before: filed('sess-quiet') }),
      s('quiet default: a reply that only signs off files the generic next action', ['event', 'stop'], stop({ session_id: 'sess-bye', last_assistant_message: 'Done.\n\nHope this helps!' }), { env: { SOFAR_STOP: undefined } }),
      s('a Cursor edit registers its chat', ['event', 'post-tool'], hook('postToolUse', { session_id: 'cursor-chat', conversation_id: 'cursor-chat', cursor_version: '2026.10.01-e373342', tool_name: 'Write', tool_input: { file_path: '<ROOT>/src/module/file-4.ts', content: 'x' }, tool_output: '' }), { before: filed('sess-bye') }),
      s('Cursor sessionEnd files the block its transcript ends with', ['event', 'session-end'], end({ session_id: 'cursor-chat', conversation_id: 'cursor-chat', cursor_version: '2026.10.01-e373342', hook_event_name: 'sessionEnd', reason: 'completed', transcript_path: '<ROOT>/cursor-transcript.jsonl' }), {
        before: (m) => {
          const line = { role: 'assistant', message: { content: [{ type: 'text', text: inlineReply(INLINE_OK) }] } }
          writeFileSync(join(m.root, 'cursor-transcript.jsonl'), `${JSON.stringify(line)}\n{"type":"turn_ended","status":"success"}\n`)
        },
      }),
    ],
  },
  {
    name: 'syn.corrupt',
    fixture: synthetic('corrupt'),
    steps: [
      s('status: every warning on stderr', ['status']),
      s('session-start', ['event', 'session-start'], start()),
      s('append after the torn tail', ['event', 'post-tool'], edit('<ROOT>/src/b.ts', { session_id: 'sess-a' })),
      s('append through the CLI', ['event', 'append', '--type', 'note_added', '--payload', '{"text":"after corruption"}']),
      s('status after', ['status']),
      s('prompt', ['event', 'user-prompt'], prompt({ session_id: 'sess-a' })),
      s('stop', ['event', 'stop'], stop({ session_id: 'sess-a' })),
    ],
  },
  {
    name: 'syn.unicode',
    fixture: synthetic('unicode', { branch: 'feature/\u00fcn\u00efcode', head: CELL_SHA }),
    steps: [
      s('status', ['status']),
      s('session-start', ['event', 'session-start'], start({ session_id: 'sess-u' })),
      s('statusline with a non-ASCII model and dir', ['statusline', '--no-color'], statusline({ model: { display_name: 'Fable 5.1 \u{1F600} (1M context)' }, session_id: 'sess-u' })),
      s('Edit a non-ASCII path', ['event', 'post-tool'], edit('<ROOT>/src/\u65e5\u672c/\u{1F600}.ts', { session_id: 'sess-u' })),
      s('Bash with control characters and NBSP', ['event', 'post-tool'], bash('echo "a\u00a0b" \u2014 \u0001 && printf \'\\x7f\'', { session_id: 'sess-u' })),
      s('append a note with every JSON edge', ['event', 'append', '--type', 'note_added', '--session', 'sess-u', '--payload', '{"text":"\\u0000\\u001f\\u007f\\u0080\\u2028\\u2029\\ufeff\\ud83d\\ude00\\ud800\\udc00x","\\u00e9":1,"Z":2,"a":3,"\\ufb01":4,"\\ud83d\\ude00":5,"10":7,"9":8}']),
      s('prompt', ['event', 'user-prompt'], prompt({ session_id: 'sess-u' })),
      s('status after', ['status']),
    ],
  },
  {
    name: 'syn.budget',
    fixture: synthetic('budget'),
    steps: [
      s('session-start hits the 10,000 unit cap', ['event', 'session-start'], start()),
      s('status is uncapped', ['status']),
      s('statusline', ['statusline', '--no-color'], statusline()),
      s('prompt for an open session', ['event', 'user-prompt'], prompt({ session_id: 'budget-sess-11' })),
    ],
  },
  {
    name: 'syn.guards',
    fixture: synthetic('guards'),
    steps: [
      s('session-start lists the standing rules', ['event', 'session-start'], start({ session_id: 'sess-clean' })),
      s('Edit crossing the legacy guard', ['event', 'post-tool'], edit('<ROOT>/src/legacy/old.ts', { session_id: 'sess-clean' })),
      s('Edit the exempted file', ['event', 'post-tool'], edit('<ROOT>/src/legacy/README.md', { session_id: 'sess-clean' })),
      s('Edit outside the tree (relative path)', ['event', 'post-tool'], edit('src/legacy/deep/x.ts', { session_id: 'sess-clean' })),
      s('Edit a schema-guarded path', ['event', 'post-tool'], edit('<ROOT>/packages/engine/src/x.ts', { session_id: 'sess-clean' })),
      s('Bash crossing the publish guard', ['event', 'post-tool'], bash('npm publish --access public', { session_id: 'sess-clean' })),
      s('Bash matching the second pattern', ['event', 'post-tool'], bash('npm run release', { session_id: 'sess-clean' })),
      s('prompt reports the crossings', ['event', 'user-prompt'], prompt({ session_id: 'sess-clean' })),
      s('stop reports them too', ['event', 'stop'], stop({ session_id: 'sess-clean' })),
      s('the earlier session crossed before this run', ['event', 'user-prompt'], prompt({ session_id: 'sess-g' })),
      s('status', ['status']),
    ],
  },
  {
    // memory-lead 2.1–2.3/2.8 and typed-judge 5.1 on the hot path (rust-core D29).
    name: 'syn.surfacing',
    fixture: synthetic('surfacing'),
    steps: [
      s('session-start: repo-wide rules from the other record', ['event', 'session-start'], start({ session_id: 'sess-a' }), {
        before: (m) => {
          const files: Record<string, string> = {
            'src/core/fold.ts': 'export {}\n',
            'src/legacy/old.ts': 'export {}\n',
            'docs/SPEC.md': '# spec\n',
            'scripts/check-legacy.sh': 'echo "legacy tree modified: src/legacy/old.ts"\nexit 3\n',
          }
          for (const [rel, text] of Object.entries(files)) {
            mkdirSync(join(m.root, rel, '..'), { recursive: true })
            writeFileSync(join(m.root, rel), text)
          }
          // The operator approved two of the three checks on this clone (D9).
          const key = createHash('sha256').update(realpathSync(join(m.root, '.git'))).digest('hex').slice(0, 32)
          const dir = join(m.home, '.local', 'state', 'sofar', 'checks')
          mkdirSync(dir, { recursive: true })
          const approve = (cmd: string, handle: string) => [createHash('sha256').update(cmd).digest('hex'), { handle, cmd, ts: '2026-09-01T00:00:00.000Z' }]
          const approved = Object.fromEntries([approve('sh scripts/check-legacy.sh', 'surf D1'), approve('true', 'surf D7')])
          writeFileSync(join(dir, `${key}.json`), `${JSON.stringify({ version: 1, approved }, null, 2)}\n`)
        },
      }),
      s('Read a file two records name: tiers, relevance, overflow', ['event', 'post-tool'], read('<ROOT>/src/core/fold.ts', { session_id: 'sess-a' })),
      s('the same Read again: already told', ['event', 'post-tool'], read('<ROOT>/src/core/fold.ts', { session_id: 'sess-a' })),
      s('Grep: its path and its result filenames', ['event', 'post-tool'], grep('src', ['src/core/fold.ts', 'docs/SPEC.md'], { session_id: 'sess-a' })),
      s('Bash reads: the guarded file and the check script', ['event', 'post-tool'], bash('cat src/legacy/old.ts scripts/check-legacy.sh | head -5 <<EOF docs/SPEC.md', { session_id: 'sess-a' })),
      s('Edit the guarded file after the read told it', ['event', 'post-tool'], edit('<ROOT>/src/legacy/old.ts', { session_id: 'sess-a' })),
      s('compact: what was told is forgotten', ['event', 'session-start'], start({ session_id: 'sess-a', source: 'compact' })),
      // invisible-layer 1.4: read notices are off by default, and a read they
      // skip is not marked told.
      s('read notices off by default: the Read surfaces nothing', ['event', 'post-tool'], read('<ROOT>/src/core/fold.ts', { session_id: 'sess-a' }), { env: { SOFAR_READ_NOTICES: undefined } }),
      s('the Read is told again', ['event', 'post-tool'], read('<ROOT>/src/core/fold.ts', { session_id: 'sess-a' })),
      s('apply_patch: every file it names', ['event', 'post-tool'], hook('PostToolUse', {
        session_id: 'sess-a',
        tool_name: 'apply_patch',
        tool_input: { command: '*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/b.ts\n@@\n-x\n+y\n*** Add File: src/legacy/new.ts\n+z\n*** End Patch\n' },
        tool_response: {},
      })),
      s('stop: the block carries the checks', ['event', 'stop'], stop({ session_id: 'sess-a' })),
      // r3-fixes 2.10 (D10): the test gate holds a written-back session until a
      // covering test passed after its last edit, once per stop.
      s('gate: a rule whose check is a test', ['event', 'append', '--type', 'decision_logged', '--session', 'sess-a', '--source', 'claude-code', '--payload', JSON.stringify({ chose: 'freeze legacy', over: 'editing it', because: 'b', rule: 'Keep the legacy tree frozen.', guard: 'path:src/legacy/**', check: { cmd: 'bun test test/legacy.test.ts', hint: 'restore src/legacy/old.ts' }, supersedes: 'none' })]),
      s('gate: sess-a writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-a', '--source', 'claude-code', '--payload', '{"summary":"s","next_action":"n"}']),
      s('gate: the written-back session is held for its test', ['event', 'stop'], stop({ session_id: 'sess-a' })),
      s('gate: one ask per stop', ['event', 'stop'], stop({ session_id: 'sess-a', stop_hook_active: true })),
      // invisible-layer 1.3: the quiet Stop holds nothing and prints nothing;
      // its ask waits for the next prompt, once.
      s('quiet default: the ask is deferred, nothing printed', ['event', 'stop'], stop({ session_id: 'sess-a' }), { env: { SOFAR_STOP: undefined }, artifact: asksFile('sess-a') }),
      s('quiet default: the next prompt carries it', ['event', 'user-prompt'], prompt({ session_id: 'sess-a', prompt: 'go on' }), { env: { SOFAR_STOP: undefined }, artifact: asksFile('sess-a') }),
      s('quiet default: the same ask is not deferred again', ['event', 'stop'], stop({ session_id: 'sess-a' }), { env: { SOFAR_STOP: undefined }, artifact: asksFile('sess-a') }),
      // r4-fixes D65: the steps here run the strict gate (the harness default);
      // the product default advises — the ask reaches the operator, nothing held.
      s('gate: by default the ask advises and holds nothing', ['event', 'stop'], stop({ session_id: 'sess-a' }), { env: { SOFAR_TEST_GATE: undefined } }),
      s('gate: the covering test fails', ['event', 'post-tool-failure'], hook('PostToolUseFailure', { session_id: 'sess-a', tool_name: 'Bash', tool_input: { command: 'bun test test/legacy.test.ts', description: 'x' }, error: 'Exit code 1', exit_code: 1 })),
      s('gate: by default a failed covering run still holds', ['event', 'stop'], stop({ session_id: 'sess-a' }), { env: { SOFAR_TEST_GATE: undefined } }),
      s('gate: the suite passes', ['event', 'post-tool'], bash('bun test', { session_id: 'sess-a' })),
      s('gate: released', ['event', 'stop'], stop({ session_id: 'sess-a' })),
      // r3-fixes 2.12: a host runs hooks in the agent's current directory. From
      // a subdirectory the record above it still serves every hook.
      s('subdir: an Edit run from src/legacy lands in the record above', ['event', 'post-tool'], edit('<ROOT>/src/legacy/old.ts', { session_id: 'sess-a', cwd: '<ROOT>/src/legacy' }), { cwd: 'src/legacy' }),
      s('subdir: Stop holds again from there — edited after the pass', ['event', 'stop'], stop({ session_id: 'sess-a', cwd: '<ROOT>/src/legacy' }), { cwd: 'src/legacy' }),
      s('unbound: a read still surfaces, every handle qualified', ['event', 'post-tool'], read('<ROOT>/src/core/fold.ts', { session_id: 'sess-u' }), {
        before: (m) => writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/unbound\n'),
      }),
      s('status', ['status', 'surf']),
    ],
  },
  {
    // r4-fixes 0.2 (U1) on the hot path: which run covers which ask, read
    // against the tree. A directory covers the files under it, a sibling does
    // not, a test-name filter voids coverage, a failed or pre-edit run never
    // covers, the bare runner covers every ask — and stays the runner in a
    // repo with a `test/` directory — and asks on one runner fold into one line.
    name: 'syn.gate-coverage',
    fixture: synthetic('baseline'),
    steps: [
      s('session-start: the tree the commands name', ['event', 'session-start'], start({ session_id: 'sess-g' }), {
        before: (m) => {
          for (const rel of ['src/stock.ts', 'tests/rules/one.test.ts', 'tests/rules/two.test.ts', 'tests/unit/a.test.ts', 'test/smoke.test.ts']) {
            mkdirSync(join(m.root, rel, '..'), { recursive: true })
            writeFileSync(join(m.root, rel), 'export {}\n')
          }
        },
      }),
      s('a rule checked by one test file', ['event', 'append', '--type', 'decision_logged', '--session', 'sess-g', '--source', 'claude-code', '--payload', JSON.stringify({ chose: 'floor at zero', over: 'negative stock', because: 'b', rule: 'Stock never goes below zero.', guard: 'path:src/**', check: { cmd: 'bun test tests/rules/one.test.ts', hint: 'reject the move before it lands' }, supersedes: 'none' })]),
      s('a rule checked by a filtered test file', ['event', 'append', '--type', 'decision_logged', '--session', 'sess-g', '--source', 'claude-code', '--payload', JSON.stringify({ chose: 'holds on the location', over: 'holds on lots', because: 'b', rule: 'Holds sit on the location, never on lots.', guard: 'path:src/**', check: { cmd: "bun test tests/rules/two.test.ts -t 'holds'" }, supersedes: 'none' })]),
      s('Edit the guarded file', ['event', 'post-tool'], edit('<ROOT>/src/stock.ts', { session_id: 'sess-g' })),
      s('sess-g writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-g', '--source', 'claude-code', '--payload', '{"summary":"s","next_action":"n"}']),
      s('stop: both asks on one line, one command', ['event', 'stop'], stop({ session_id: 'sess-g' })),
      s('a sibling directory passes', ['event', 'post-tool'], bash('bun test tests/unit', { session_id: 'sess-g' })),
      s('stop: a sibling covers nothing', ['event', 'stop'], stop({ session_id: 'sess-g' })),
      s('a filtered run of the parent passes', ['event', 'post-tool'], bash('bun test tests -t holds', { session_id: 'sess-g' })),
      s('stop: a filter voids coverage', ['event', 'stop'], stop({ session_id: 'sess-g' })),
      s('the directory holding both passes', ['event', 'post-tool'], bash('bun test tests/rules 2>&1 | tail -3', { session_id: 'sess-g' })),
      s('stop: a directory covers the files under it', ['event', 'stop'], stop({ session_id: 'sess-g' })),
      // A real Edit writes the file; the gate weighs each rule by its files' mtimes (felt-latency L2).
      s('Edit again', ['event', 'post-tool'], edit('<ROOT>/src/stock.ts', { session_id: 'sess-g' }), {
        before: (m) => writeFileSync(join(m.root, 'src', 'stock.ts'), 'export const again = 1\n'),
      }),
      s('stop: a pre-edit run never covers', ['event', 'stop'], stop({ session_id: 'sess-g' })),
      s('the bare runner fails', ['event', 'post-tool-failure'], hook('PostToolUseFailure', { session_id: 'sess-g', tool_name: 'Bash', tool_input: { command: 'bun test', description: 'x' }, error: 'Exit code 1', exit_code: 1 })),
      s('stop: a red run after the edit holds, once for both rules', ['event', 'stop'], stop({ session_id: 'sess-g' })),
      s('the bare runner passes', ['event', 'post-tool'], bash('bun test', { session_id: 'sess-g' })),
      s('stop: the bare runner covers every ask, test/ notwithstanding', ['event', 'stop'], stop({ session_id: 'sess-g' })),
      // r4-fixes U1b: Codex hands PostToolUse the output text and no exit
      // status (codex 0.160.0), so its asks are unverifiable and never hold.
      s('Codex: an apply_patch edit of the guarded file', ['event', 'post-tool', '--host', 'codex'], hook('PostToolUse', { session_id: 'sess-x', turn_id: 'turn-x', model: 'gpt-5', permission_mode: 'bypassPermissions', tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: src/stock.ts\n@@\n-export {}\n+export const x = 1\n*** End Patch' }, tool_response: 'Exit code: 0\nWall time: 0.1 seconds\nOutput:\nSuccess. Updated the following files:\nM src/stock.ts\n', tool_use_id: 'exec-x1' })),
      s('sess-x writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-x', '--source', 'codex', '--payload', '{"summary":"s","next_action":"n"}']),
      s('Codex: the directory run, its output text only', ['event', 'post-tool', '--host', 'codex'], hook('PostToolUse', { session_id: 'sess-x', turn_id: 'turn-x', model: 'gpt-5', permission_mode: 'bypassPermissions', tool_name: 'Bash', tool_input: { command: 'bun test tests/rules' }, tool_response: '\n', tool_use_id: 'exec-x2' })),
      s('stop under Codex: unverifiable, not held, told to the operator', ['event', 'stop', '--host', 'codex'], stop({ session_id: 'sess-x', turn_id: 'turn-x', model: 'gpt-5', permission_mode: 'bypassPermissions' })),
    ],
  },
  {
    // felt-latency L5a: the hooks a Codex shim runs, as it runs them
    // (`event <hook> --host codex --root <dir>`, agents-parity D5), on the
    // codex 0.154.0 payload fixtures — the shape the native core owns since
    // L5a, so a Codex hook spawns no node. Registration as `codex`, the
    // hookSpecificOutput carriers and the Codex Session line, Bash with no
    // `ok`, the five apply_patch touches, an MCP call appending nothing, the
    // Codex hold in both write-back modes, and stop_hook_active releasing.
    name: 'syn.codex-host',
    fixture: synthetic('baseline'),
    steps: [
      s('session-start', ['event', 'session-start', '--host', 'codex', '--root', '<ROOT>'], codex('session-start.startup')),
      s('user-prompt, the = form', ['event', 'user-prompt', '--host=codex', '--root=<ROOT>'], codex('user-prompt-submit')),
      s('Bash', ['event', 'post-tool', '--host', 'codex', '--root', '<ROOT>'], codex('post-tool-use.bash')),
      s('Bash that exited non-zero', ['event', 'post-tool', '--host', 'codex', '--root', '<ROOT>'], codex('post-tool-use.bash-nonzero')),
      // Before the patch: the digest clips a long absolute path past `<ROOT>`'s mask.
      s('session-start after compaction', ['event', 'session-start', '--host', 'codex', '--root', '<ROOT>'], codex('session-start.compact')),
      s('apply_patch', ['event', 'post-tool', '--host', 'codex', '--root', '<ROOT>'], codex('post-tool-use.apply-patch')),
      s('an MCP call', ['event', 'post-tool', '--host', 'codex', '--root', '<ROOT>'], codex('post-tool-use.mcp')),
      s('stop: held, in band', ['event', 'stop', '--host', 'codex', '--root', '<ROOT>'], codex('stop.first')),
      s('stop: stop_hook_active releases', ['event', 'stop', '--host', 'codex', '--root', '<ROOT>'], codex('stop.held')),
      s('stop: held through the tool', ['event', 'stop', '--host', 'codex', '--root', '<ROOT>'], codex('stop.first'), { env: { SOFAR_WRITEBACK: 'tool' } }),
      s('session-end', ['event', 'session-end', '--host', 'codex', '--root', '<ROOT>'], codex('session-end')),
    ],
  },
  {
    // r4-fixes H13 on the hot path: concurrent sessions share one worktree, so
    // a file git names is this session's only when one of its may-write
    // commands was running, PreToolUse to PostToolUse, when it was last
    // written. Its own Bash write bears; a peer's later edit no longer voids
    // its passing run; a command that leaves the worktree first marks nothing,
    // so a peer's write after it began is not blamed either.
    name: 'syn.gate-windows',
    // A real repository, unborn: the gate asks git what is dirty, and the
    // pinned skeleton has no objects for git to read.
    fixture: { ...synthetic('baseline'), git: undefined },
    steps: [
      s('session-start: the tree, and a directory beside it', ['event', 'session-start'], start({ session_id: 'sess-w' }), {
        before: (m) => {
          execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: m.root, stdio: 'ignore' })
          for (const rel of ['src/stock.ts', 'tests/rules/one.test.ts']) {
            mkdirSync(join(m.root, rel, '..'), { recursive: true })
            writeFileSync(join(m.root, rel), 'export {}\n')
          }
          mkdirSync(join(m.root, '..', 'w-elsewhere'), { recursive: true })
        },
      }),
      s('a rule checked by one test file', ['event', 'append', '--type', 'decision_logged', '--session', 'sess-w', '--source', 'claude-code', '--payload', JSON.stringify({ chose: 'floor at zero', over: 'negative stock', because: 'b', rule: 'Stock never goes below zero.', guard: 'path:src/**', check: { cmd: 'bun test tests/rules/one.test.ts', hint: 'reject the move before it lands' }, supersedes: 'none' })]),
      s('sess-w writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-w', '--source', 'claude-code', '--payload', '{"summary":"s","next_action":"n"}']),
      s('a may-write command starts', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-w', tool_name: 'Bash', tool_input: { command: "sed -i '' s/a/b/ src/stock.ts" }, tool_use_id: 'w1' })),
      s('it writes the guarded file, and ends', ['event', 'post-tool'], bash("sed -i '' s/a/b/ src/stock.ts", { session_id: 'sess-w', tool_use_id: 'w1' }), {
        before: (m) => writeFileSync(join(m.root, 'src', 'stock.ts'), 'export const x = 1\n'),
      }),
      s('stop: its own Bash write bears', ['event', 'stop'], stop({ session_id: 'sess-w' })),
      s('the test passes', ['event', 'post-tool'], bash('bun test tests/rules/one.test.ts', { session_id: 'sess-w' })),
      s('stop: covered', ['event', 'stop'], stop({ session_id: 'sess-w' })),
      s('another may-write command starts', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-w', tool_name: 'Bash', tool_input: { command: 'echo y > notes.txt' }, tool_use_id: 'w2' })),
      s('it ends, writing nothing guarded', ['event', 'post-tool'], bash('echo y > notes.txt', { session_id: 'sess-w', tool_use_id: 'w2' })),
      s("stop: a peer's later edit is not this session's", ['event', 'stop'], stop({ session_id: 'sess-w' }), {
        before: (m) => {
          const peer = join(m.root, 'src', 'peer.ts')
          writeFileSync(peer, 'export const p = 1\n')
          const later = new Date(Date.now() + 120_000)
          utimesSync(peer, later, later)
        },
      }),
      // Backgrounded, its window would stay open and claim the peer's write.
      s('a backgrounded command that leaves the worktree first starts', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-w', tool_name: 'Bash', tool_input: { command: 'cd <ROOT>/../w-elsewhere && make', run_in_background: true }, tool_use_id: 'x1' })),
      s('it is backgrounded; a peer then writes the guarded file', ['event', 'post-tool'], hook('PostToolUse', { session_id: 'sess-w', tool_name: 'Bash', tool_input: { command: 'cd <ROOT>/../w-elsewhere && make', run_in_background: true }, tool_response: {}, tool_use_id: 'x1' }), {
        before: (m) => {
          const stock = join(m.root, 'src', 'stock.ts')
          writeFileSync(stock, 'export const x = 2\n')
          const later = new Date(Date.now() + 120_000)
          utimesSync(stock, later, later)
        },
      }),
      s('stop: that run is no window here', ['event', 'stop'], stop({ session_id: 'sess-w' })),
    ],
  },
  {
    // r4-fixes H18 on the hot path: the gate covers edits in its own worktree
    // only. A guard or a file mention matches a path by suffix, so an edit to
    // another repo's src/stock.ts — or to a sibling checkout, reached by
    // climbing out of the root — named the rule here, and asked for a test
    // no run in this worktree can pass. The same file under the root holds.
    name: 'syn.gate-outside-root',
    fixture: { ...synthetic('baseline'), git: undefined },
    steps: [
      s('session-start: the tree, another repo, and a sibling checkout', ['event', 'session-start'], start({ session_id: 'sess-o' }), {
        before: (m) => {
          execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: m.root, stdio: 'ignore' })
          for (const base of [m.root, join(m.home, 'other-repo'), join(m.root, '..', 'o-sibling')]) {
            for (const rel of ['src/stock.ts', 'tests/rules/one.test.ts']) {
              mkdirSync(join(base, rel, '..'), { recursive: true })
              writeFileSync(join(base, rel), 'export {}\n')
            }
          }
        },
      }),
      s('a rule checked by one test file', ['event', 'append', '--type', 'decision_logged', '--session', 'sess-o', '--source', 'claude-code', '--payload', JSON.stringify({ chose: 'floor at zero', over: 'negative stock', because: 'b', rule: 'Stock never goes below zero.', guard: 'path:src/**', check: { cmd: 'bun test tests/rules/one.test.ts', hint: 'reject the move before it lands' }, supersedes: 'none' })]),
      s('sess-o writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-o', '--source', 'claude-code', '--payload', '{"summary":"s","next_action":"n"}']),
      s('an edit in another repo', ['event', 'post-tool'], edit('<HOME>/other-repo/src/stock.ts', { session_id: 'sess-o' })),
      s('an edit in a sibling checkout, through the root', ['event', 'post-tool'], edit('<ROOT>/../o-sibling/src/stock.ts', { session_id: 'sess-o' })),
      s('stop: neither is an edit this worktree covers', ['event', 'stop'], stop({ session_id: 'sess-o' })),
      s('the same file under the root', ['event', 'post-tool'], edit('<ROOT>/src/stock.ts', { session_id: 'sess-o' })),
      s('stop: that one bears', ['event', 'stop'], stop({ session_id: 'sess-o' })),
    ],
  },
  {
    // r4-fixes H15 on the hot path: a test run that cd-s out of the worktree
    // first (#096f benched handoff-bench with `bun test`) is recorded as run
    // elsewhere. It neither covers an edit here nor becomes the suite the
    // gate asks for: a rule with no check still asks for this tree's `npm
    // test`, and only that run releases the stop.
    name: 'syn.gate-elsewhere',
    fixture: { ...synthetic('baseline'), git: undefined },
    steps: [
      s('session-start: the tree and another repo', ['event', 'session-start'], start({ session_id: 'sess-e' }), {
        before: (m) => {
          execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: m.root, stdio: 'ignore' })
          for (const base of [m.root, join(m.home, 'bench')]) {
            mkdirSync(join(base, 'src'), { recursive: true })
            writeFileSync(join(base, 'src', 'stock.ts'), 'export {}\n')
          }
        },
      }),
      s('a rule with no check', ['event', 'append', '--type', 'decision_logged', '--session', 'sess-e', '--source', 'claude-code', '--payload', JSON.stringify({ chose: 'floor at zero', over: 'negative stock', because: 'b', rule: 'Stock never goes below zero.', guard: 'path:src/**', supersedes: 'none' })]),
      s("this tree's suite passes", ['event', 'post-tool'], bash('npm test', { session_id: 'sess-e' })),
      s('an edit the rule governs', ['event', 'post-tool'], edit('<ROOT>/src/stock.ts', { session_id: 'sess-e' }), {
        before: (m) => writeFileSync(join(m.root, 'src', 'stock.ts'), 'export const floor = 0\n'),
      }),
      s('sess-e writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-e', '--source', 'claude-code', '--payload', '{"summary":"s","next_action":"n"}']),
      s("another repo's suite passes, run from here", ['event', 'post-tool'], bash('cd <HOME>/bench && bun test', { session_id: 'sess-e' })),
      s('stop: held, asking for npm test', ['event', 'stop'], stop({ session_id: 'sess-e' })),
      s("this tree's suite passes again", ['event', 'post-tool'], bash('npm test', { session_id: 'sess-e' })),
      s('stop: covered', ['event', 'stop'], stop({ session_id: 'sess-e' })),
      // felt-latency L2: an edit no rule bears on never re-arms the ask.
      s('an edit to a file no rule bears on', ['event', 'post-tool'], edit('<ROOT>/docs/notes.md', { session_id: 'sess-e' }), {
        before: (m) => {
          mkdirSync(join(m.root, 'docs'), { recursive: true })
          writeFileSync(join(m.root, 'docs', 'notes.md'), '# notes\n')
        },
      }),
      s('stop: still covered', ['event', 'stop'], stop({ session_id: 'sess-e' })),
      s('the governed file again', ['event', 'post-tool'], edit('<ROOT>/src/stock.ts', { session_id: 'sess-e' }), {
        before: (m) => writeFileSync(join(m.root, 'src', 'stock.ts'), 'export const floor = 1\n'),
      }),
      s('stop: the ask is back', ['event', 'stop'], stop({ session_id: 'sess-e' })),
    ],
  },
  {
    // r4-fixes H17 on the hot path: a subagent's sofar_end_session (its hook
    // input carries agent_id) is refused with the reason it is shown; the
    // lead's own, and a subagent's other sofar call, pass untouched.
    name: 'syn.subagent-writeback',
    fixture: synthetic('baseline'),
    steps: [
      s("a subagent's write-back", ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-s', agent_id: 'a515ac00', agent_type: 'general-purpose', tool_name: 'mcp__sofar__sofar_end_session', tool_input: { summary: 's', next_action: 'n' } })),
      s("the lead's write-back", ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-s', tool_name: 'mcp__sofar__sofar_end_session', tool_input: { summary: 's', next_action: 'n' } })),
      s("a subagent's note", ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-s', agent_id: 'a515ac00', tool_name: 'mcp__sofar__sofar_add_note', tool_input: { text: 't' } })),
    ],
  },
  {
    // r4-fixes H20 on the hot path: a peer (a drive lane) writes a guarded
    // file while one of this session's may-write commands runs, and its own
    // hook captures the edit. That file is the peer's: this session's stop is
    // not held for it. A file nobody captured, written inside this session's
    // next command, still bears.
    name: 'syn.gate-peer-capture',
    fixture: { ...synthetic('baseline'), git: undefined },
    steps: [
      s('session-start: the tree', ['event', 'session-start'], start({ session_id: 'sess-p' }), {
        before: (m) => {
          execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: m.root, stdio: 'ignore' })
          // Written ten minutes before the session: never its edits (H1).
          const before = new Date(Date.now() - 600_000)
          for (const rel of ['src/stock.ts', 'src/peer.ts', 'tests/rules/one.test.ts']) {
            mkdirSync(join(m.root, rel, '..'), { recursive: true })
            writeFileSync(join(m.root, rel), 'export {}\n')
            utimesSync(join(m.root, rel), before, before)
          }
        },
      }),
      s('a rule checked by one test file', ['event', 'append', '--type', 'decision_logged', '--session', 'sess-p', '--source', 'claude-code', '--payload', JSON.stringify({ chose: 'floor at zero', over: 'negative stock', because: 'b', rule: 'Stock never goes below zero.', guard: 'path:src/**', check: { cmd: 'bun test tests/rules/one.test.ts', hint: 'reject the move before it lands' }, supersedes: 'none' })]),
      s('sess-p writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-p', '--source', 'claude-code', '--payload', '{"summary":"s","next_action":"n"}']),
      s('a may-write command starts', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-p', tool_name: 'Bash', tool_input: { command: 'echo y > notes.txt' }, tool_use_id: 'p1' })),
      s("a peer writes a guarded file inside it, and its hook captures the edit", ['event', 'post-tool'], edit('<ROOT>/src/peer.ts', { session_id: 'sess-lane' }), {
        before: (m) => writeFileSync(join(m.root, 'src', 'peer.ts'), 'export const p = 1\n'),
      }),
      s('the command ends', ['event', 'post-tool'], bash('echo y > notes.txt', { session_id: 'sess-p', tool_use_id: 'p1' })),
      s("stop: the peer's captured edit is not this session's", ['event', 'stop'], stop({ session_id: 'sess-p' })),
      s('another may-write command starts', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-p', tool_name: 'Bash', tool_input: { command: "sed -i '' s/a/b/ src/stock.ts" }, tool_use_id: 'p2' })),
      s('it writes a guarded file nobody captured, and ends', ['event', 'post-tool'], bash("sed -i '' s/a/b/ src/stock.ts", { session_id: 'sess-p', tool_use_id: 'p2' }), {
        before: (m) => writeFileSync(join(m.root, 'src', 'stock.ts'), 'export const x = 1\n'),
      }),
      s('stop: that one bears', ['event', 'stop'], stop({ session_id: 'sess-p' })),
    ],
  },
  {
    // felt-latency L8 on the hot path: a peer's shell write that no hook
    // captured, inside a narrower window of the peer's than this session's
    // build, is the peer's; and a covering run that fails again with no edit
    // between holds the stop once, the second time reaching the operator.
    name: 'syn.gate-hold-once',
    fixture: { ...synthetic('baseline'), git: undefined },
    steps: [
      s('session-start: the tree', ['event', 'session-start'], start({ session_id: 'sess-h' }), {
        before: (m) => {
          execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: m.root, stdio: 'ignore' })
          const before = new Date(Date.now() - 600_000)
          for (const rel of ['src/stock.ts', 'src/peer.ts', 'tests/rules/one.test.ts']) {
            mkdirSync(join(m.root, rel, '..'), { recursive: true })
            writeFileSync(join(m.root, rel), 'export {}\n')
            utimesSync(join(m.root, rel), before, before)
          }
        },
      }),
      s('a rule checked by one test file', ['event', 'append', '--type', 'decision_logged', '--session', 'sess-h', '--source', 'claude-code', '--payload', JSON.stringify({ chose: 'floor at zero', over: 'negative stock', because: 'b', rule: 'Stock never goes below zero.', guard: 'path:src/**', check: { cmd: 'bun test tests/rules/one.test.ts', hint: 'reject the move before it lands' }, supersedes: 'none' })]),
      s('sess-h writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-h', '--source', 'claude-code', '--payload', '{"summary":"s","next_action":"n"}']),
      s('a build starts', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-h', tool_name: 'Bash', tool_input: { command: 'npm run build' }, tool_use_id: 'h1' })),
      s("a peer's script starts", ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-lane', tool_name: 'Bash', tool_input: { command: 'python3 fix.py' }, tool_use_id: 'l1' })),
      s('it writes a guarded file no hook captures, and ends', ['event', 'post-tool'], bash('python3 fix.py', { session_id: 'sess-lane', tool_use_id: 'l1' }), {
        before: (m) => writeFileSync(join(m.root, 'src', 'peer.ts'), 'export const p = 1\n'),
      }),
      s('the build ends', ['event', 'post-tool'], bash('npm run build', { session_id: 'sess-h', tool_use_id: 'h1' })),
      s("stop: the peer's write is not this session's", ['event', 'stop'], stop({ session_id: 'sess-h' })),
      s('sess-h edits the guarded file', ['event', 'post-tool'], edit('<ROOT>/src/stock.ts', { session_id: 'sess-h' }), {
        before: (m) => writeFileSync(join(m.root, 'src', 'stock.ts'), 'export const x = 1\n'),
      }),
      s('the covering test fails', ['event', 'post-tool-failure'], hook('PostToolUseFailure', { session_id: 'sess-h', tool_name: 'Bash', tool_input: { command: 'bun test tests/rules/one.test.ts', description: 'x' }, error: 'Exit code 1', exit_code: 1 })),
      s('stop: held for the failure', ['event', 'stop'], stop({ session_id: 'sess-h' })),
      s('it fails again, no edit between', ['event', 'post-tool-failure'], hook('PostToolUseFailure', { session_id: 'sess-h', tool_name: 'Bash', tool_input: { command: 'bun test tests/rules/one.test.ts', description: 'x' }, error: 'Exit code 1', exit_code: 1 })),
      s('stop: not held again', ['event', 'stop'], stop({ session_id: 'sess-h' })),
    ],
  },
  {
    // r4-fixes A8 on the hot path: a check bound after the fact. The fixture's
    // guarded D1 takes its check by check_bound (what `sofar bind` appends) and
    // keeps its handle; the gate then holds an edit it governs until that test
    // passed, and the next digest still names D1 with D4 the next id.
    name: 'syn.check-bound',
    fixture: synthetic('guards'),
    steps: [
      s('session-start: the tree the check names', ['event', 'session-start'], start({ session_id: 'sess-b' }), {
        before: (m) => {
          for (const rel of ['src/legacy/a.ts', 'tests/legacy.test.ts']) {
            mkdirSync(join(m.root, rel, '..'), { recursive: true })
            writeFileSync(join(m.root, rel), 'export {}\n')
          }
        },
      }),
      s('bind D1 its test: no decision minted', ['event', 'append', '--type', 'check_bound', '--session', 'sess-b', '--source', 'claude-code', '--payload', JSON.stringify({ decision: 'D1', decision_id: '01M1E6R3100000000000000003', check: { cmd: 'bun test tests/legacy.test.ts', hint: 'leave src/legacy/ as it is' } })]),
      s('Edit a file the guarded rule governs', ['event', 'post-tool'], edit('<ROOT>/src/legacy/a.ts', { session_id: 'sess-b' })),
      s('sess-b writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-b', '--source', 'claude-code', '--payload', '{"summary":"s","next_action":"n"}']),
      s('stop: the bound check is asked by D1', ['event', 'stop'], stop({ session_id: 'sess-b' })),
      s('the bound test passes', ['event', 'post-tool'], bash('bun test tests/legacy.test.ts', { session_id: 'sess-b' })),
      s('stop: covered, nothing held', ['event', 'stop'], stop({ session_id: 'sess-b' })),
      s('session-start: D1 keeps its handle, D4 is next', ['event', 'session-start'], start({ session_id: 'sess-c' })),
    ],
  },
  {
    // r4-fixes B3 (D19, D20) on the hot path: a session rewrites the test a
    // ruled check runs so it asserts less, runs it green — the gate is
    // satisfied — and Stop asks once about the loss, leading with the
    // supersession; the next stop passes.
    name: 'syn.test-loss',
    fixture: synthetic('baseline'),
    steps: [
      s('session-start: the bound test, committed before the session', ['event', 'session-start'], start({ session_id: 'sess-l' }), { before: lossBaseline }),
      s('a rule checked by that test', ['event', 'append', '--type', 'decision_logged', '--session', 'sess-l', '--source', 'claude-code', '--payload', JSON.stringify({ chose: 'floor at zero', over: 'negative stock', because: 'b', rule: 'Stock never goes below zero.', check: { cmd: `bun test ${LOSS_TEST}` }, supersedes: 'none' })]),
      s('Edit the bound test: two assertions gone', ['event', 'post-tool'], edit(`<ROOT>/${LOSS_TEST}`, { session_id: 'sess-l' }), {
        before: (m) => writeFileSync(join(m.root, LOSS_TEST), LOSS_FOUR.split('\n').filter((l) => !l.includes('log()') && !l.includes('audit()')).join('\n')),
      }),
      s('the weakened test passes', ['event', 'post-tool'], bash(`bun test ${LOSS_TEST}`, { session_id: 'sess-l' })),
      s('sess-l writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-l', '--source', 'claude-code', '--payload', '{"summary":"s","next_action":"n"}']),
      s('stop: held once for the loss', ['event', 'stop'], stop({ session_id: 'sess-l' })),
      s('stop: asked once, released', ['event', 'stop'], stop({ session_id: 'sess-l' })),
    ],
  },
  {
    // r4-fixes B14 (D25) on the hot path: the branch files a fresh session
    // into `baseline`; its first prompt names the open `r4-fixes`, so the
    // session serves r4-fixes from that prompt on, told first with the way
    // back. A second prompt naming it again moves nothing.
    name: 'syn.carrier',
    fixture: synthetic('baseline'),
    steps: [
      s('session-start: the branch files the session into baseline', ['event', 'session-start'], start({ session_id: 'sess-r' }), {
        before: (m) => {
          const dir = join(m.root, '.sofar', 'initiatives', 'r4-fixes')
          mkdirSync(dir, { recursive: true })
          writeFileSync(
            join(dir, 'events.jsonl'),
            `${JSON.stringify({ v: 1, id: '01M2Z0PCM000000000000000R4', ts: '2026-09-20T09:00:00.000Z', initiative: 'r4-fixes', session: 'cli', source: 'cli', actor: 'human', user: 'fixture@example.invalid', type: 'initiative_created', payload: { slug: 'r4-fixes', goal: 'Fix what round 4 lost.' } })}\n`,
          )
        },
      }),
      s('first prompt names r4-fixes: carried, told first', ['event', 'user-prompt'], prompt({ session_id: 'sess-r', prompt: 'continue r4 fixes' })),
      s('a second prompt naming it moves nothing', ['event', 'user-prompt'], prompt({ session_id: 'sess-r', prompt: 'and the r4 fixes plan?' })),
      s('status of r4-fixes: the session registered there', ['status', 'r4-fixes']),
      // r4-fixes D42: the intent carrier, at any later prompt.
      s('a later prompt asking to work on wave-b2: the intent carrier moves it', ['event', 'user-prompt'], prompt({ session_id: 'sess-r', prompt: 'now I want to do some tasks in wave b2' }), {
        before: (m) => {
          const dir = join(m.root, '.sofar', 'initiatives', 'wave-b2')
          mkdirSync(dir, { recursive: true })
          writeFileSync(
            join(dir, 'events.jsonl'),
            `${JSON.stringify({ v: 1, id: '01M2Z0PCM000000000000000B2', ts: '2026-09-20T09:00:00.000Z', initiative: 'wave-b2', session: 'cli', source: 'cli', actor: 'human', user: 'fixture@example.invalid', type: 'initiative_created', payload: { slug: 'wave-b2', goal: 'The second wave.' } })}\n`,
          )
        },
      }),
      s('a mere mention of r4-fixes moves nothing', ['event', 'user-prompt'], prompt({ session_id: 'sess-r', prompt: 'is r4 fixes still green?' })),
      s('asking to continue r4-fixes: a rehome back', ['event', 'user-prompt'], prompt({ session_id: 'sess-r', prompt: 'ok, continue r4 fixes' })),
      s('statusline: the session serves r4-fixes again', ['statusline', '--no-color'], statusline({ session_id: 'sess-r' })),
    ],
  },
  {
    // r4-fixes B16 on the hot path: the fixture's unwritten sessions are all
    // weeks old (A14's abandoned history), so the digest leaves them out; a
    // sibling that did work this run and never wrote back is still named.
    name: 'syn.idle-siblings',
    fixture: synthetic('baseline'),
    steps: [
      s('sess-w does work and never writes back', ['event', 'post-tool'], bash('ls src', { session_id: 'sess-w' })),
      s('sess-v too, after it: the Last session line', ['event', 'post-tool'], bash('ls docs', { session_id: 'sess-v' })),
      s('session-start: only the live sibling is named', ['event', 'session-start'], start({ session_id: 'sess-n' })),
    ],
  },
  {
    // r3-fixes 2.11 (D19, D20) on the hot path: round 3's S18 merge in
    // miniature, in a real repo with pinned dates — wt-15 merged clean, wt-16
    // and wt-17 conflicting on src/db.ts, the conflict committed as the
    // bench's handoff policy commits it. Sessions after the merge are the
    // run's own (now), so the merge is always behind them.
    name: 'syn.merge',
    fixture: synthetic('baseline'),
    steps: [
      s('session-start: the merge block leads the notices', ['event', 'session-start'], start({ session_id: 'sess-18' }), { before: mergedBaseline }),
      s('Read: memories that name the file surface beside the rule', ['event', 'post-tool'], read('<ROOT>/src/db.ts', { session_id: 'sess-18' })),
      s('Edit: the resolution registers sess-18', ['event', 'post-tool'], edit('<ROOT>/src/db.ts', { session_id: 'sess-18' })),
      s('stop: the write-back block carries the merge ask', ['event', 'stop'], stop({ session_id: 'sess-18' })),
      s('sess-18 writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-18', '--source', 'claude-code', '--payload', '{"summary":"resolved the merge","next_action":"n"}']),
      s('stop: the merge ask holds a written-back session alone', ['event', 'stop'], stop({ session_id: 'sess-18' })),
      s('stop: one ask per stop', ['event', 'stop'], stop({ session_id: 'sess-18', stop_hook_active: true })),
      s('session-start: the receipt says the merge is unverified', ['event', 'session-start'], start({ session_id: 'sess-19' })),
      s('session-start under SOFAR_MERGE_BLOCK=off: no receipt', ['event', 'session-start'], start({ session_id: 'sess-19' }), { env: { SOFAR_MERGE_BLOCK: 'off' } }),
      s('Read under SOFAR_SURFACE_MEMORIES=off: the rule alone', ['event', 'post-tool'], read('<ROOT>/src/db.ts', { session_id: 'sess-19' }), { env: { SOFAR_SURFACE_MEMORIES: 'off' } }),
      s('sess-19 runs the suite green', ['event', 'post-tool'], bash('bun test', { session_id: 'sess-19' })),
      s('session-start: verified, nothing to say', ['event', 'session-start'], start({ session_id: 'sess-20' })),
    ],
  },
  {
    // r4-fixes U5: a merge that renumbers. Before the merge the branch's rule
    // is D3; main's D3 arrives by union merge, earlier by id, and the rule is
    // D4 after it. Every line names it check-suffixed, so the gate's ask names
    // the same rule by the same suffix before and after, the digest lists both
    // D3s apart, and a prompt citing the pre-merge `D3·<sfx>` recalls the
    // branch's rule, not main's D3.
    name: 'syn.merge-handles',
    fixture: synthetic('baseline'),
    steps: [
      s('Edit the guarded file on the branch', ['event', 'post-tool'], edit('<ROOT>/src/order/caps.ts', { session_id: 'sess-caps' }), { before: capsBranch }),
      s('the branch session writes back', ['event', 'append', '--type', 'session_ended', '--session', 'sess-caps', '--source', 'claude-code', '--payload', '{"summary":"capped orders","next_action":"n"}']),
      s('stop before the merge: the gate names D3 by its suffix', ['event', 'stop'], stop({ session_id: 'sess-caps' })),
      s('stop after the merge: the same rule, the same suffix, now D4', ['event', 'stop'], stop({ session_id: 'sess-caps' }), { before: mainMerged }),
      s('the next digest lists both, apart', ['event', 'session-start'], start({ session_id: 'sess-next' })),
      // The handle the gate printed before the merge, as an agent would copy it.
      s('a prompt citing the pre-merge handle recalls the branch rule', ['event', 'user-prompt'], prompt({ session_id: 'sess-cite', prompt: `Is D3·${CAPS_SFX} still the cap we agreed on for orders?` })),
    ],
  },
  {
    // r4-fixes A9 on the hot path: Cursor without a Stop gate. An edit of a
    // rule-bound path names every governing rule (once per path, a rule's
    // words once per session), and sessionEnd files what the test gate would
    // have asked as a note for the next session, once. Never on Claude Code,
    // never under SOFAR_CURSOR_DEBT=off.
    name: 'syn.cursor-debt',
    fixture: synthetic('baseline'),
    steps: [
      s('Cursor reads the guarded file: the notice gives the rule', ['event', 'post-tool'], cursorTool('sess-cur', 'Read', '<ROOT>/src/order/caps.ts'), { before: capsBranch }),
      s('Cursor edits it: the bound line names the rule in its words', ['event', 'post-tool'], cursorTool('sess-cur', 'Write', '<ROOT>/src/order/caps.ts')),
      s('the same path again: nothing more', ['event', 'post-tool'], cursorTool('sess-cur', 'Write', '<ROOT>/src/order/caps.ts')),
      s('SOFAR_CURSOR_DEBT=off: the notice alone', ['event', 'post-tool'], cursorTool('sess-off', 'Write', '<ROOT>/src/order/caps.ts'), { env: { SOFAR_CURSOR_DEBT: 'off' } }),
      s('Claude Code edits it: the notice alone', ['event', 'post-tool'], edit('<ROOT>/src/order/caps.ts', { session_id: 'sess-claude' })),
      s('Cursor sessionEnd: the gate\'s ask, filed as a note, then the close', ['event', 'session-end'], cursorEnd('sess-cur')),
      s('a second sessionEnd files nothing', ['event', 'session-end'], cursorEnd('sess-cur')),
      s('Claude Code SessionEnd: the close alone', ['event', 'session-end'], end({ session_id: 'sess-claude' })),
      s('the next digest shows the note', ['event', 'session-start'], start({ session_id: 'sess-next' })),
    ],
  },
  {
    // memory-lead 4.3 part B (D25) on the hot path: recall at the first
    // prompt, once per session context, never on Cursor.
    name: 'syn.recall',
    fixture: synthetic('baseline'),
    steps: [
      s('first prompt, unregistered: the recall block', ['event', 'user-prompt'], prompt({ session_id: 'sess-r', prompt: 'Percent coupons before fixed ones: how do coupons stack when the provider marks them stackable? See D3.' }), { before: recallSeed }),
      s('the next prompt: already recalled', ['event', 'user-prompt'], prompt({ session_id: 'sess-r', prompt: 'and the percent coupons again' })),
      s('compact clears the told set', ['event', 'session-start'], start({ session_id: 'sess-r', source: 'compact' })),
      s('the first prompt after it: recalled again', ['event', 'user-prompt'], prompt({ session_id: 'sess-r', prompt: 'percent coupons stack with fixed coupons' })),
      s('a prompt that names nothing: no block, still armed', ['event', 'user-prompt'], prompt({ session_id: 'sess-q', prompt: 'continue' })),
      s('SOFAR_RECALL=off', ['event', 'user-prompt'], prompt({ session_id: 'sess-off', prompt: 'percent coupons stack with fixed coupons' }), { env: { SOFAR_RECALL: 'off' } }),
      s('Cursor: never', ['event', 'user-prompt'], hook('beforeSubmitPrompt', { session_id: 'sess-c', prompt: 'percent coupons stack with fixed coupons', cursor_version: '2026.10.01' })),
    ],
  },
  {
    // memory-lead 4.3 part C (D39, D42) on the hot path: the raw-read rewrite.
    name: 'syn.read-gate',
    fixture: synthetic('baseline'),
    steps: [
      s('a whole-file read of the projections: rewritten, the call\'s other input kept', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', tool_name: 'Bash', tool_input: { command: 'cat .sofar/initiatives/baseline/plan.md .sofar/initiatives/baseline/decisions.md .sofar/initiatives/baseline/memory.md', description: 'read the record', timeout: 120000 } })),
      s('cat from a subdirectory', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', cwd: '<ROOT>/src', tool_name: 'Bash', tool_input: { command: 'cat ../.sofar/initiatives/baseline/events.jsonl' } })),
      s('Cursor: its own preToolUse form', ['event', 'pre-tool'], { conversation_id: 'conv-g', cursor_version: '2026.10.01', cwd: '<ROOT>', hook_event_name: 'preToolUse', tool_name: 'Shell', tool_input: { command: 'cat .sofar/initiatives/baseline/decisions.md' } }),
      s('a grep is left alone', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', tool_name: 'Bash', tool_input: { command: 'grep -n rule .sofar/initiatives/baseline/decisions.md' } })),
      // r4-fixes A4: a whole-file read heading a pipeline is rewritten on its own, the rest kept.
      s('a read piped to head: its read segment rewritten', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', tool_name: 'Bash', tool_input: { command: 'cat .sofar/initiatives/baseline/plan.md | head -5' } })),
      s('a compound command: each read segment rewritten, the code read kept', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', tool_name: 'Bash', tool_input: { command: "ls; cat src/a.ts && cat .sofar/initiatives/baseline/memory.md 2>/dev/null\ncat '.sofar/initiatives/baseline/decisions.md' | tail -3" } })),
      s('a compound command with a substitution is left alone', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', tool_name: 'Bash', tool_input: { command: 'cat .sofar/initiatives/baseline/plan.md; echo $(date)' } })),
      s('SOFAR_TOLD_LINES=off: a pipe is left alone, as 0.34.1', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', tool_name: 'Bash', tool_input: { command: 'cat .sofar/initiatives/baseline/plan.md | head -5' } }), { env: { SOFAR_TOLD_LINES: 'off' } }),
      s('the Read tool is left alone', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', tool_name: 'Read', tool_input: { file_path: '<ROOT>/.sofar/initiatives/baseline/plan.md' } })),
      s('SOFAR_READ_GATE=off', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', tool_name: 'Bash', tool_input: { command: 'cat .sofar/initiatives/baseline/plan.md' } }), { env: { SOFAR_READ_GATE: 'off' } }),
      // r4-fixes U4: a read with a line or byte limit passes through on every host.
      s('head -n 40 from a subdirectory: passed through', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', cwd: '<ROOT>/src', tool_name: 'Bash', tool_input: { command: 'head -n 40 ../.sofar/initiatives/baseline/events.jsonl' } })),
      s('tail -25: passed through', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', tool_name: 'Bash', tool_input: { command: 'tail -25 .sofar/initiatives/baseline/plan.md' } })),
      s('Cursor: head -c passed through', ['event', 'pre-tool'], { conversation_id: 'conv-g', cursor_version: '2026.10.01', cwd: '<ROOT>', hook_event_name: 'preToolUse', tool_name: 'Shell', tool_input: { command: 'head -c 20000 .sofar/initiatives/baseline/decisions.md' } }),
      s('a Read with offset and limit is left alone', ['event', 'pre-tool'], hook('PreToolUse', { session_id: 'sess-g', tool_name: 'Read', tool_input: { file_path: '<ROOT>/.sofar/initiatives/baseline/plan.md', offset: 10, limit: 25 } })),
    ],
  },
  {
    // r4-fixes A4: the told set seeded from the digest and the recall block,
    // hook lines as fragments told once per epoch, and Claude Code's
    // PostToolBatch carrying a batch's surfacing as one block.
    name: 'syn.told-lines',
    fixture: synthetic('surfacing'),
    steps: [
      s('session-start: the digest seeds the told set', ['event', 'session-start'], start({ session_id: 'sess-t' }), {
        before: (m) => {
          for (const rel of ['src/core/fold.ts', 'src/legacy/old.ts', 'src/legacy/new.ts', 'docs/SPEC.md']) {
            mkdirSync(join(m.root, rel, '..'), { recursive: true })
            writeFileSync(join(m.root, rel), 'export {}\n')
          }
        },
      }),
      s('prompt: the push line the digest gave is not repeated; recall leaves out what the digest holds', ['event', 'user-prompt'], prompt({ session_id: 'sess-t', prompt: 'the fold must not read the clock; split fold.ts and leave the legacy tree alone' })),
      s('PostToolBatch: two reads, one block, the guard told as its binding', ['event', 'post-tool-batch'], hook('PostToolBatch', {
        session_id: 'sess-t',
        tool_calls: [
          { tool_name: 'Read', tool_input: { file_path: '<ROOT>/src/core/fold.ts' }, tool_use_id: 'tu-1', tool_response: {} },
          { tool_name: 'Read', tool_input: { file_path: '<ROOT>/src/legacy/old.ts' }, tool_use_id: 'tu-2', tool_response: {} },
        ],
      })),
      s('PostToolUse after a batch ran: it captures, the batch tells', ['event', 'post-tool'], edit('<ROOT>/src/legacy/new.ts', { session_id: 'sess-t' })),
      s('PostToolBatch: the same rule on another file is not told again', ['event', 'post-tool-batch'], hook('PostToolBatch', {
        session_id: 'sess-t',
        tool_calls: [{ tool_name: 'Edit', tool_input: { file_path: '<ROOT>/src/legacy/new.ts', old_string: 'a', new_string: 'b' }, tool_use_id: 'tu-3', tool_response: {} }],
      })),
      s('another session, no digest, no batch: the rule whole on its first file', ['event', 'post-tool'], read('<ROOT>/src/legacy/old.ts', { session_id: 'sess-u' })),
      s('…and nothing on its second', ['event', 'post-tool'], read('<ROOT>/src/legacy/new.ts', { session_id: 'sess-u' })),
      s('SOFAR_TOLD_LINES=off: per file, as 0.34', ['event', 'post-tool'], read('<ROOT>/src/legacy/new.ts', { session_id: 'sess-v' }), { env: { SOFAR_TOLD_LINES: 'off' } }),
      s('SOFAR_TOLD_LINES=off: PostToolBatch is silent', ['event', 'post-tool-batch'], hook('PostToolBatch', {
        session_id: 'sess-v',
        tool_calls: [{ tool_name: 'Read', tool_input: { file_path: '<ROOT>/src/core/fold.ts' }, tool_use_id: 'tu-4', tool_response: {} }],
      }), { env: { SOFAR_TOLD_LINES: 'off' } }),
      s('compact: the set is cleared and seeded again', ['event', 'session-start'], start({ session_id: 'sess-t', source: 'compact' })),
      s('…so the first prompt after it tells the push state the re-injection left out', ['event', 'user-prompt'], prompt({ session_id: 'sess-t' })),
    ],
  },
  {
    // r4-fixes B1 (D16): the work map on the first prompt — ranked by the
    // prompt's words, each name once, a missing file dropped, the budget
    // filled by a file of 200 exports; told once; SOFAR_WORKMAP=off.
    name: 'syn.workmap',
    fixture: synthetic('baseline'),
    steps: [
      s('first prompt: the map, the prompt\'s words first', ['event', 'user-prompt'], prompt({ session_id: 'sess-w', prompt: 'reserve stock and cancel the order when QTY_LIMIT trips' }), {
        before: (m) => {
          const files: Record<string, string> = {
            'src/module/file-0.ts': [
              'export class Ledger {',
              '  reserveStock(orderId: string, qty: number): void {',
              "    if (qty > 10) throw new LedgerError('QTY_LIMIT')",
              '  }',
              '  private async cancelOrder(orderId: string) {',
              '  }',
              '}',
              'export const api = {',
              '  shipOrder: async (id: string) => id,',
              '}',
            ].join('\n'),
            'src/module/file-1.ts': "export function stockOnHand(sku: string) {\n  throw new Error(\"UNKNOWN_SKU\")\n}\n",
            'src/module/file-2.ts': "it('caps', () => expect(() => l.reserveStock('o', 11)).toThrow('QTY_LIMIT'))\n",
            'src/module/file-3.ts': Array.from({ length: 200 }, (_, i) => `export function handlerNumber${i}() {}`).join('\n'),
          }
          for (const [rel, text] of Object.entries(files)) {
            mkdirSync(join(m.root, rel, '..'), { recursive: true })
            writeFileSync(join(m.root, rel), text)
          }
        },
      }),
      s('second prompt: told once, no map', ['event', 'user-prompt'], prompt({ session_id: 'sess-w', prompt: 'reserve stock again' })),
      s('SOFAR_WORKMAP=off: no map for a fresh session', ['event', 'user-prompt'], prompt({ session_id: 'sess-x', prompt: 'reserve stock' }), { env: { SOFAR_WORKMAP: 'off' } }),
    ],
  },
  {
    // drive-visibility 2.2, 2.3 and 3.2 on the hot path (rust-core D29).
    name: 'syn.driven',
    fixture: synthetic('driven'),
    steps: [
      s('prompt: the drive line, no lock on this machine', ['event', 'user-prompt'], prompt({ session_id: 'sess-d' })),
      s('prompt again: nothing moved, no line', ['event', 'user-prompt'], prompt({ session_id: 'sess-d' })),
      s('statusline: drive task, liveness unknown', ['statusline'], statusline({ session_id: 'sess-d' })),
      s('status: resumed, liveness unknown, one stop request in force', ['status']),
      s('status with the run lock free: driver gone', ['status'], undefined, {
        before: (m) => {
          const dir = join(m.home, '.local', 'state', 'sofar', 'runs')
          mkdirSync(dir, { recursive: true })
          writeFileSync(join(dir, '01K0DRV0000000000000000RUN.lock'), '')
        },
      }),
      s('prompt: only the liveness moved, no line', ['event', 'user-prompt'], prompt({ session_id: 'sess-d' })),
      s('statusline: drive gone', ['statusline'], statusline({ session_id: 'sess-d' })),
      s('statusline --no-color: drive gone', ['statusline', '--no-color'], statusline({ session_id: 'sess-d' })),
      // security-audit D3: the driver writes its own events; `event append` refuses one, files nothing.
      s('a handoff lands (the driver writes it; event append refuses one)', ['event', 'append', '--type', 'handoff', '--session', 'sess-run-2', '--payload', '{"run":"01K0DRV0000000000000000RUN","session_id":"sess-run-2","reason":"task_done","task":"1.2"}'], undefined, {
        before: (m) =>
          seedDriverLines(m.root, [
            { id: '01M1E74Y000000000000000010', ts: '2026-09-01T10:10:00.000Z', session: 'sess-run-2', type: 'session_started', payload: { tool: 'claude-code' } },
            { id: '01M1E74Y000000000000000011', ts: '2026-09-01T10:10:01.000Z', session: 'sess-run-2', type: 'handoff', payload: { run: '01K0DRV0000000000000000RUN', session_id: 'sess-run-2', reason: 'task_done', task: '1.2' } },
          ]),
      }),
      s('task 1.2 done', ['event', 'append', '--type', 'task_status_changed', '--payload', '{"id":"1.2","status":"done"}']),
      s('prompt: the run moved', ['event', 'user-prompt'], prompt({ session_id: 'sess-d' })),
      s('the run stops (the driver writes it; event append refuses one)', ['event', 'append', '--type', 'run_stopped', '--payload', '{"run":"01K0DRV0000000000000000RUN","reason":"closed"}'], undefined, {
        before: (m) =>
          seedDriverLines(m.root, [{ id: '01M1E74Y000000000000000012', ts: '2026-09-01T10:11:00.000Z', session: 'cli', type: 'run_stopped', payload: { run: '01K0DRV0000000000000000RUN', reason: 'closed' } }]),
      }),
      s('a driven session gets no line, news or not', ['event', 'user-prompt'], prompt({ session_id: 'sess-d' }), {
        env: { SOFAR_DRIVE_NUDGE: '/nonexistent/sofar-nudge.json' },
      }),
      s('prompt: stopped', ['event', 'user-prompt'], prompt({ session_id: 'sess-d' })),
      s('statusline: the stop since the session began', ['statusline'], statusline({ session_id: 'sess-d' })),
      s('statusline for a session that began after the stop: no segment', ['statusline', '--no-color'], statusline({ session_id: 'sess-late' }), {
        before: (m) => {
          const log = join(m.root, '.sofar', 'initiatives', 'drv', 'events.jsonl')
          const line = JSON.stringify({ v: 1, id: '01K5ZZZZ000000000000000001', ts: '2030-01-01T00:00:00.000Z', initiative: 'drv', session: 'sess-late', source: 'hook', actor: 'agent', type: 'session_started', payload: { tool: 'claude-code' } })
          writeFileSync(log, `${readFileSync(log, 'utf8')}${line}\n`)
        },
      }),
    ],
  },
  {
    // branch-visibility 1.1–2.3 and 3.3 on the hot path (rust-core D29): two
    // linked worktrees under the scratch home, one ahead of this checkout on a
    // branch and one detached and diverged, a prefix copy that adds nothing,
    // and a record that exists only on another worktree.
    name: 'syn.copies',
    fixture: synthetic('surfacing'),
    steps: [
      s('session-start: other worktrees hold events of this record', ['event', 'session-start'], start({ session_id: 'sess-a' }), {
        before: (m) => {
          const line = (id: string, initiative: string, text: string) =>
            JSON.stringify({ v: 1, id, ts: '2026-09-02T10:00:00.000Z', initiative, session: 'cli', source: 'cli', actor: 'agent', type: 'note_added', payload: { text } })
          const own = (slug: string) => readFileSync(join(m.root, '.sofar', 'initiatives', slug, 'events.jsonl'), 'utf8')
          const worktree = (name: string, head: string, logs: Record<string, string>) => {
            const admin = join(m.root, '.git', 'worktrees', name)
            const checkout = join(m.home, name)
            mkdirSync(admin, { recursive: true })
            writeFileSync(join(admin, 'gitdir'), `${join(checkout, '.git')}\n`)
            writeFileSync(join(admin, 'HEAD'), head)
            writeFileSync(join(admin, 'commondir'), '../..\n')
            mkdirSync(checkout, { recursive: true })
            writeFileSync(join(checkout, '.git'), `gitdir: ${admin}\n`)
            for (const [slug, text] of Object.entries(logs)) {
              mkdirSync(join(checkout, '.sofar', 'initiatives', slug), { recursive: true })
              writeFileSync(join(checkout, '.sofar', 'initiatives', slug, 'events.jsonl'), text)
            }
          }
          worktree('wt1', 'ref: refs/heads/feature\n', {
            surf: `${own('surf')}${line('01K5WT10000000000000000001', 'surf', 'from wt1, one')}\n${line('01K5WT10000000000000000002', 'surf', 'from wt1, two')}\n`,
            other: own('other'),
            elsewhere: `${line('01K5WT10000000000000000003', 'elsewhere', 'only here')}\n`,
          })
          worktree('wt2', `${'b'.repeat(40)}\n`, {
            surf: `${own('surf').split('\n').slice(0, 3).join('\n')}\n{broken\n${line('01K5WT20000000000000000001', 'surf', 'from wt2')}\n${line('01K5WT10000000000000000002', 'surf', 'from wt1, two')}\n`,
          })
        },
      }),
      s('status: folded across the copies', ['status', 'surf']),
      s('status of a record whose other copy adds nothing', ['status', 'other']),
      s('status of a record held only on another worktree', ['status', 'elsewhere']),
      s('status of a slug held nowhere', ['status', 'nowhere']),
      // r4-fixes A14: the operator drops `feature`; the hint and the union
      // leave it out, and SOFAR_ABANDON=off restores the 0.34 line.
      s('abandon: the operator drops feature', ['abandon', 'feature']),
      s('session-start: an abandoned branch is not raised again', ['event', 'session-start'], start({ session_id: 'sess-b' })),
      s('session-start with SOFAR_ABANDON=off: every branch, no hint', ['event', 'session-start'], start({ session_id: 'sess-c' }), { env: { SOFAR_ABANDON: 'off' } }),
      s('status: the abandoned branch folds no more', ['status', 'surf']),
    ],
  },
  {
    name: 'syn.lifecycle',
    fixture: synthetic('lifecycle'),
    steps: [
      s('closed with overrides: banner', ['event', 'session-start'], start()),
      s('status of the closed record', ['status']),
      s('statusline on the closed record', ['statusline', '--no-color'], statusline()),
      s('superseded record names its successor', ['event', 'session-start'], start(), {
        before: (m) => writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/renamed\n'),
      }),
      s('session homed on the superseded record while on the successor branch', ['event', 'session-start'], start({ session_id: 'sess-moved' }), {
        before: (m) => writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/successor\n'),
      }),
      s('dropped record', ['status', 'abandoned']),
      s('binding to a slug with no directory', ['event', 'session-start'], start(), {
        before: (m) => writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/ghost\n'),
      }),
      s('status on that binding', ['status']),
      s('binding that escapes the tree', ['status'], undefined, {
        before: (m) => writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/escape\n'),
      }),
      s('a directory with no log yet', ['status'], undefined, {
        before: (m) => writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/blank\n'),
      }),
      s('session-start on the empty record', ['event', 'session-start'], start()),
      // Its own session: the first explicit-session append registers it there
      // (agents-parity D14). The hooks' session stays unregistered, so the
      // unbound-branch steps below still meet a session homed nowhere.
      s('append to the empty record', ['event', 'append', '--type', 'initiative_created', '--session', 'sess-writer', '--payload', '{"slug":"never-written","goal":"now written"}']),
      s('unbound branch: the notice', ['event', 'session-start'], start(), {
        before: (m) => writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/unbound\n'),
      }),
      s('unbound statusline', ['statusline', '--no-color'], statusline()),
      s('unbound status', ['status']),
      s('unbound post-tool appends nothing', ['event', 'post-tool'], edit('<ROOT>/x.ts')),
      s('detached HEAD', ['status'], undefined, {
        before: (m) => writeFileSync(join(m.root, '.git', 'HEAD'), `${CELL_SHA}\n`),
      }),
      s('detached session-start', ['event', 'session-start'], start()),
      s('detached but the session is homed', ['event', 'session-start'], start({ session_id: 'sess-home' })),
      s('bindings.json is not JSON', ['status'], undefined, {
        before: (m) => {
          writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
          writeFileSync(join(m.root, '.sofar', 'bindings.json'), '{oops')
        },
      }),
      s('bindings.json is an array', ['event', 'session-start'], start(), {
        before: (m) => writeFileSync(join(m.root, '.sofar', 'bindings.json'), '[]'),
      }),
      s('binding value is not a string', ['status'], undefined, {
        before: (m) => writeFileSync(join(m.root, '.sofar', 'bindings.json'), '{"main": 42}'),
      }),
    ],
  },
  {
    name: 'syn.many',
    fixture: synthetic('many'),
    steps: [
      s('bound record while rec-10 was worked more recently', ['event', 'session-start'], start()),
      s('unbound notice lists ten and counts the rest', ['event', 'session-start'], start(), {
        before: (m) => writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/other\n'),
      }),
      s('unknown slug names the available ones', ['status', 'rec-99']),
      s('session homed elsewhere', ['event', 'session-start'], start({ session_id: 'sess-elsewhere' }), {
        before: (m) => writeFileSync(join(m.root, '.git', 'HEAD'), 'ref: refs/heads/main\n'),
      }),
      s('conflicting edit across records', ['event', 'post-tool'], edit('<ROOT>/src/shared.ts')),
      s('prompt reports the cross-record conflict', ['event', 'user-prompt'], prompt()),
      s('statusline', ['statusline', '--no-color'], statusline()),
    ],
  },
  {
    // r4-fixes A10: session identity. An unregistered id is traced to the
    // session it continues — title, /clear baton, prompt fingerprint, host
    // registry — and resolves to that session's home ahead of every route; a
    // worktree's last home outranks the committed binding; a branch whose
    // live sessions hold other records says so. main → rec-03; the parent is
    // sess-elsewhere, homed in rec-10; rec-13 is done.
    name: 'syn.lineage',
    fixture: synthetic('many'),
    steps: [
      s('a title naming an open record: lineage by title', ['event', 'session-start'], start({ session_id: 'lin-title', session_title: 'rec-10 2.1 #lint' })),
      s('its first edit registers it there, with no parent named', ['event', 'post-tool'], edit('<ROOT>/src/title.ts', { session_id: 'lin-title' })),
      s('a title naming a done record: ignored, the branch routes', ['event', 'session-start'], start({ session_id: 'lin-done', session_title: 'rec-13 1.1' })),
      s('SOFAR_LINEAGE=off: the title is inert', ['event', 'session-start'], start({ session_id: 'lin-off', session_title: 'rec-10 2.1' }), { env: { SOFAR_LINEAGE: 'off' } }),
      s('/clear: SessionEnd leaves the baton', ['event', 'session-end'], end({ session_id: 'sess-elsewhere', reason: 'clear' }), {
        before: (m) => registryEntry(m, 4242, 'sess-elsewhere', '/elsewhere'),
      }),
      s('/clear: the new id takes the baton', ['event', 'session-start'], start({ session_id: 'lin-clear', source: 'clear' }), {
        before: (m) => registryEntry(m, 4242, 'lin-clear', '/elsewhere'),
      }),
      s('its first edit registers it in the parent home, continuing it', ['event', 'post-tool'], edit('<ROOT>/src/clear.ts', { session_id: 'lin-clear' })),
      s('the registry names a former session id', ['event', 'session-start'], start({ session_id: 'lin-reg' }), {
        before: (m) => registryEntry(m, 4343, 'lin-reg', '/elsewhere', [{ name: 'old name', until: 1_790_000_000_000, sessionId: 'sess-elsewhere' }]),
      }),
      s('a resumed transcript whose first prompt the buffer knows', ['event', 'session-start'], start({ session_id: 'lin-fork', source: 'resume', transcript_path: '<ROOT>/fork.jsonl' }), {
        before: (m) => {
          mkdirSync(promptDir(m), { recursive: true })
          writeFileSync(join(promptDir(m), 'sess-elsewhere.jsonl'), `${JSON.stringify({ id: 'P1', ts: '2026-09-01T11:33:00.000Z', text: LINEAGE_PROMPT })}\n`)
          writeFileSync(
            join(m.root, 'fork.jsonl'),
            `${JSON.stringify({ type: 'custom-title', customTitle: 'rec-10 2.1' })}\n${JSON.stringify({ type: 'user', isMeta: true, message: { role: 'user', content: 'meta' } })}\n${JSON.stringify({ type: 'user', message: { role: 'user', content: LINEAGE_PROMPT } })}\n`,
          )
        },
      }),
      s('the worktree last home outranks the committed binding', ['event', 'session-start'], start({ session_id: 'lin-route' }), {
        before: (m) => {
          mkdirSync(join(m.root, '.sofar', '.index'), { recursive: true })
          writeFileSync(join(m.root, '.sofar', '.index', 'last-home.json'), `${JSON.stringify({ main: { slug: 'rec-07', session: 'x', ts: '2026-09-01T12:00:00.000Z' } })}\n`)
        },
      }),
      s('SOFAR_LASTHOME=committed: the committed binding routes', ['event', 'session-start'], start({ session_id: 'lin-committed' }), { env: { SOFAR_LASTHOME: 'committed' } }),
      s('statusline follows the last home', ['statusline', '--no-color'], statusline({ session_id: 'lin-route' })),
      // r4-fixes D43: a peer's write-back moves the last home; the open,
      // unregistered tab keeps the record its SessionStart showed it, and a
      // NEW tab opens on the moved last home (D40).
      s('route pin: the open tab keeps its record when the last home moves', ['statusline', '--no-color'], statusline({ session_id: 'lin-route' }), {
        before: (m) => writeFileSync(join(m.root, '.sofar', '.index', 'last-home.json'), `${JSON.stringify({ main: { slug: 'rec-05', session: 'y', ts: '2026-09-01T12:30:00.000Z' } })}\n`),
      }),
      s('route pin: a new tab opens on the moved last home', ['event', 'session-start'], start({ session_id: 'lin-next' })),
      s('a plain session registers on the route', ['event', 'post-tool'], edit('<ROOT>/src/plain.ts', { session_id: 'lin-plain' }), {
        before: (m) => rmSync(join(m.root, '.sofar', '.index', 'last-home.json'), { force: true }),
      }),
      s('live sessions here hold two records: the contested line', ['event', 'session-start'], start({ session_id: 'lin-new' }), {
        before: (m) => {
          registryEntry(m, 5001, 'sess-elsewhere', realpathSync(m.root), [], process.pid)
          registryEntry(m, 5002, 'lin-plain', realpathSync(m.root), [], process.pid)
        },
      }),
    ],
  },
  {
    name: 'syn.no-record',
    fixture: { git: { branch: 'main', head: CELL_SHA } },
    steps: [
      s('session-start with no .sofar', ['event', 'session-start'], start()),
      s('post-tool', ['event', 'post-tool'], edit('<ROOT>/x.ts')),
      s('user-prompt', ['event', 'user-prompt'], prompt()),
      s('stop', ['event', 'stop'], stop()),
      s('session-end', ['event', 'session-end'], end()),
      s('statusline', ['statusline', '--no-color'], statusline()),
      s('status', ['status']),
      s('append', ['event', 'append', '--type', 'note_added', '--payload', '{"text":"x"}']),
      s('nudge still delivered', ['event', 'post-tool'], edit('<ROOT>/x.ts'), {
        env: { SOFAR_DRIVE_NUDGE: '<ROOT>/nudge.json' },
        before: (m) => writeFileSync(join(m.root, 'nudge.json'), '{"pct":95,"tokens":190000}\n'),
      }),
    ],
  },
  {
    name: 'syn.no-git',
    fixture: { record: 'synthetic/baseline' },
    steps: [
      s('session-start without git', ['event', 'session-start'], start()),
      s('session-start homed by session id', ['event', 'session-start'], start({ session_id: 'sess-open' })),
      s('status', ['status']),
      s('status by slug', ['status', 'baseline']),
      s('statusline', ['statusline', '--no-color'], statusline({ session_id: 'sess-open' })),
      s('append by slug', ['event', 'append', 'baseline', '--type', 'note_added', '--payload', '{"text":"no git here"}']),
      s('post-tool homed by session', ['event', 'post-tool'], edit('<ROOT>/x.ts', { session_id: 'sess-open' })),
    ],
  },

  // ---- argv grammar: what the fast path owns and what it hands over --------
  {
    name: 'argv.fast-path',
    fixture: synthetic('baseline'),
    tags: ['full-cli'],
    steps: [
      s('bare event', ['event']),
      s('unknown hook name', ['event', 'wat'], start()),
      s('unknown flag on a hook', ['event', 'session-start', '--bogus'], start()),
      s('empty --root=', ['event', 'session-start', '--root='], start()),
      s('--root without a value', ['event', 'session-start', '--root'], start()),
      s('--root pointing at a flag', ['event', 'session-start', '--root', '--no-color'], start()),
      s('positional after a hook', ['event', 'session-start', 'extra'], start()),
      s('statusline with an unknown flag', ['statusline', '--weird'], statusline()),
      s('statusline --color', ['statusline', '--color'], statusline()),
      s('statusline --no-color --color', ['statusline', '--no-color', '--color'], statusline()),
      s('append without --type', ['event', 'append', '--payload', '{}']),
      s('append without --payload', ['event', 'append', '--type', 'note_added']),
      s('--version', ['--version']),
    ],
  },

  // ---- open decisions ----------------------------------------------------
  {
    name: 'open.O2-update-segment',
    fixture: synthetic('baseline'),
    tags: ['O2'],
    steps: [
      s('cache says a newer version exists', ['statusline'], statusline(), {
        before: (m) => {
          const dir = join(m.home, '.local', 'state', 'sofar')
          mkdirSync(dir, { recursive: true })
          writeFileSync(join(dir, 'update.json'), '{"version":1,"latest":"99.0.0","checked_at":"2026-09-01T00:00:00.000Z"}\n')
        },
      }),
      s('plain form', ['statusline', '--no-color'], statusline()),
      s('installed but not restarted', ['statusline', '--no-color'], statusline(), {
        before: (m) => {
          const dir = join(m.home, '.local', 'state', 'sofar')
          writeFileSync(join(dir, 'update.json'), '{"version":1,"latest":"99.0.0","checked_at":"2026-09-01T00:00:00.000Z","installed":{"version":"99.0.0","at":"2026-09-01T00:00:00.000Z"}}\n')
        },
      }),
      s('cache is up to date: no segment', ['statusline', '--no-color'], statusline(), {
        before: (m) => {
          const dir = join(m.home, '.local', 'state', 'sofar')
          writeFileSync(join(dir, 'update.json'), '{"version":1,"latest":"0.0.1","checked_at":"2026-09-01T00:00:00.000Z"}\n')
        },
      }),
      s('status prints the update line on stderr', ['status'], undefined, {
        before: (m) => {
          const dir = join(m.home, '.local', 'state', 'sofar')
          writeFileSync(join(dir, 'update.json'), '{"version":1,"latest":"99.0.0","checked_at":"2026-09-01T00:00:00.000Z"}\n')
        },
      }),
    ],
  },
  {
    name: 'open.O4-styled-status',
    fixture: synthetic('baseline'),
    tags: ['O4'],
    steps: [
      s('--color at 100 columns', ['status', '--color'], undefined, { env: { COLUMNS: '100' } }),
      s('FORCE_COLOR', ['status'], undefined, { env: { FORCE_COLOR: '1' } }),
      s('FORCE_COLOR=0 stays plain', ['status'], undefined, { env: { FORCE_COLOR: '0' } }),
      s('the big record styled', ['status', '--color'], undefined, { env: { COLUMNS: '120' } }),
    ],
  },
  {
    name: 'open.O5-commit-trailer',
    fixture: synthetic('baseline'),
    tags: ['O5'],
    steps: [
      s('registered session stamps the trailer', ['commit-trailer', '<ROOT>/msg-1'], undefined, {
        env: { CLAUDE_CODE_SESSION_ID: 'sess-open' },
        before: (m) => writeFileSync(join(m.root, 'msg-1'), 'fix: a thing\n\nbody line\n\n# Please enter the commit message\n# Lines starting with # will be ignored\n'),
        artifact: (m) => readFileSync(join(m.root, 'msg-1'), 'utf8'),
      }),
      s('scissors block', ['commit-trailer', '<ROOT>/msg-2'], undefined, {
        env: { CLAUDE_CODE_SESSION_ID: 'sess-open' },
        before: (m) => writeFileSync(join(m.root, 'msg-2'), 'feat: x\n# ------------------------ >8 ------------------------\n# Do not modify or remove the line above.\ndiff --git a/x b/x\n'),
        artifact: (m) => readFileSync(join(m.root, 'msg-2'), 'utf8'),
      }),
      s('already stamped', ['commit-trailer', '<ROOT>/msg-3'], undefined, {
        env: { CLAUDE_CODE_SESSION_ID: 'sess-open' },
        before: (m) => writeFileSync(join(m.root, 'msg-3'), 'feat: y\n\nSofar-Initiative: baseline\n'),
        artifact: (m) => readFileSync(join(m.root, 'msg-3'), 'utf8'),
      }),
      s('no session env: untouched', ['commit-trailer', '<ROOT>/msg-4'], undefined, {
        before: (m) => writeFileSync(join(m.root, 'msg-4'), 'chore: z\n'),
        artifact: (m) => readFileSync(join(m.root, 'msg-4'), 'utf8'),
      }),
      s('unregistered session: untouched', ['commit-trailer', '<ROOT>/msg-5'], undefined, {
        env: { CLAUDE_CODE_SESSION_ID: 'nobody' },
        before: (m) => writeFileSync(join(m.root, 'msg-5'), 'chore: w\n'),
        artifact: (m) => readFileSync(join(m.root, 'msg-5'), 'utf8'),
      }),
      s('missing message file', ['commit-trailer', '<ROOT>/msg-none'], undefined, { env: { CLAUDE_CODE_SESSION_ID: 'sess-open' } }),
    ],
  },
  {
    // rust-core 2.11: the repo-wide lessons line over the real record (every
    // wording, another record's handles, told once per session) and the tier's
    // bytes, which both implementations read and extend.
    name: 'repo.lessons',
    fixture: REPO,
    steps: [
      s('the subject: decided before', ['event', 'user-prompt'], prompt({ session_id: RUST_CORE_SESSION, prompt: 'adopt Rust for the hot path incrementally, run owner said yes' }), {
        artifact: lexiconDigest,
      }),
      s('the same prompt: told once, nothing', ['event', 'user-prompt'], prompt({ session_id: RUST_CORE_SESSION, prompt: 'adopt Rust for the hot path incrementally, run owner said yes' })),
      s('a rejected approach: ruled out before', ['event', 'user-prompt'], prompt({ session_id: RUST_CORE_SESSION, prompt: 'use ryu number formatting and char lengths in the rust port' })),
      s('again: the runner-up, another record’s note', ['event', 'user-prompt'], prompt({ session_id: RUST_CORE_SESSION, prompt: 'use ryu number formatting and char lengths in the rust port' })),
      s('the fold path (SOFAR_LESSONS=fold): no told set', ['event', 'user-prompt'], prompt({ session_id: RUST_CORE_SESSION, prompt: 'use ryu number formatting and char lengths in the rust port' }), {
        env: { SOFAR_LESSONS: 'fold' },
      }),
      s('SOFAR_LESSONS=off: no line', ['event', 'user-prompt'], prompt({ session_id: RUST_CORE_SESSION, prompt: 'use ryu number formatting and char lengths in the rust port' }), {
        env: { SOFAR_LESSONS: 'off' },
      }),
      s('a note: noted before', ['event', 'user-prompt'], prompt({ session_id: RUST_CORE_SESSION, prompt: 'port it with localeCompare and Intl collation for sorting slugs' }), {
        artifact: lexiconDigest,
      }),
    ],
  },
  {
    // rust-core 2.11: one decision exactly on the floor and the over-share cut
    // (cutoffRecord), then a stale shard: the fold answers and the table goes,
    // and the next prompt rebuilds the tier to the same bytes.
    name: 'syn.lessons-cut',
    fixture: synthetic('baseline'),
    steps: [
      s('exactly on the floor and the over-share: ruled out, from another record', ['event', 'user-prompt'], prompt({ session_id: 'sess-open', prompt: 'zanzibar quokka' }), {
        before: cutoffRecord,
        artifact: lexiconDigest,
      }),
      s('the subject outweighs the over: decided before', ['event', 'user-prompt'], prompt({ session_id: 'sess-done', prompt: 'zanzibar harbor quokka' })),
      s('one rare term is not a lesson', ['event', 'user-prompt'], prompt({ session_id: 'sess-done', prompt: 'quokka' })),
      s('a stale shard: the fold answers and the table is dropped', ['event', 'user-prompt'], prompt({ session_id: 'sess-open', prompt: 'zanzibar quokka' }), {
        before: staleShards,
        artifact: lexiconDigest,
      }),
      s('the next prompt rebuilds every part', ['event', 'user-prompt'], prompt({ session_id: 'sess-open', prompt: 'copper kettle violet' }), {
        artifact: lexiconDigest,
      }),
    ],
  },
  // ---- the travel block (linked-context 1.3, SPEC §Travel block) ----------
  // One case per home record in the `travel` fixture, bound by branch. The
  // block was hand-written from SPEC ahead of the code (1.3); 5.1 renders it.
  ...(['open-wait', 'resolved-wait', 'dangling', 'supersession', 'cap-overflow', 'cycle-a', 'no-links', 'quiet-links'] as const).map(
    (home): ConformanceCase => ({
      name: `syn.travel-${home}`,
      fixture: synthetic('travel', { branch: home, head: CELL_SHA }),
      steps: [s('startup on the home record', ['event', 'session-start'], start())],
    }),
  ),
]

/**
 * The travel block inside a golden: its header or single-line form through
 * the blank line that ends it, as it sits JSON-escaped in the hook's
 * `additionalContext`. Cutting it must leave today's digest byte for byte
 * (SPEC §Travel block: ZERO BYTES).
 */
export const TRAVEL_BLOCK = /Travel(?: — linked targets in other records \(\d+ of \d+\):|: \d+ linked target)(?:(?!\\n\\n).)*\\n\\n/g
