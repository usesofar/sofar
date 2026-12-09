# CLAUDE.md — sofar repo

## Initiative record (self-hosted)
This repo's initiative record lives in `.sofar/` — follow the installed
sofar protocol block below. The archived pre-migration prose record
(read-only) lives in `product doc/`. `docs/SPEC.md` remains the
authoritative contracts.

## Engineering conventions
- TypeScript strict mode; Node ≥18; ES modules.
- Dependencies: @modelcontextprotocol/sdk, commander, chokidar (watcher),
  ulid. Nothing else without logging a Decision.
- Tests: vitest; every core module ships with tests; acceptance criteria in
  docs/SPEC.md §Acceptance criteria define "done" — do not mark a task
  complete without its criteria passing.
- Commits: small, one per task where possible, message prefixed with the
  task id (e.g. "1.3: atomic append with O_APPEND").
- Errors: never corrupt the log. Unknown/corrupt event lines are skipped
  with a warning during fold, never fatal, never rewritten.

### Citing things (the § rule)
`§` cites a section of a HAND-WRITTEN document only — docs/SPEC.md,
docs/FORMAT.md, CLAUDE.md. NEVER a generated file (plan.md, decisions.md,
memory.md, sessions/*.md): those render from events.jsonl, so a heading
there is a projection that templates can change, while the id underneath
is truth. Never a function's output either.

- Name the target VERBATIM and WHOLE — a `##`/`###` heading, or one of
  SPEC's `**Bold label**` sub-sections: `§Acceptance criteria`, not
  `§Acceptance`; `§Event envelope`, not `§Envelope`.
- Keep the citation on ONE line. A `§Sync` / `client` line-wrap is
  unresolvable by search even though it reads fine.
- CLOSE it when the next word could read as part of the heading — comma,
  parens, or reword. `§Acceptance criteria, Phase 4` ✓ · `(§CLI UI)` ✓ ·
  `the ladder in §CLI UI:` ✓ · `§CLI UI ladder` ✗ (is the section named
  "CLI UI ladder"?).
- Numbered docs take the number: `FORMAT.md §5.5`.

Tasks, phases and decisions are NOT document sections — cite them by id,
never with `§`: `record-index 4.2`, `cross-initiative-conflicts 2.2`,
`speed T2`, `Phase 3 — Contract + proof`, `D17`, `felt-cost D3`.

## Guard-rails (scope law for the Fable window)
- DO NOT build: any UI, the sync service/backend, team/identity features,
  telemetry emission. The state server serves JSON on localhost — nothing
  more.
- Schema lives ONLY in packages/schema/src/ (event payloads) and
  packages/engine/src/projections/templates/. If a change wants to touch
  schema from anywhere else, stop and restructure.
- If a task seems to require violating a guard-rail, do not proceed —
  log the conflict in Decisions and surface it to the user. Guard-rails
  yield to efficiency (session-driver D1): a token-, feature- or
  performance-efficiency gain MAY deviate from a rail, but only once a
  Decision naming the rail it supersedes is logged — before the work,
  never after.
- docs/SPEC.md is authoritative over improvisation. Deviations require a
  Decision entry.
- Zero model API calls (SPEC §Architectural invariants): sofar itself never
  calls a model — no API keys, no inference costs, no user content sent
  anywhere. Launching the operator's OWN agent process (`claude`, `codex`,
  `opencode`) under the operator's own auth is not a model call
  (session-driver D1): that process's inference is the operator's, and
  `sofar drive` needs no key, no call and no egress to launch it. Cheap-model
  or Batch-API bookkeeping is rejected (felt-cost D3); revisiting requires a
  new Decision that cites this one.

<!-- sofar:protocol -->
## Sofar protocol (jurisdiction is total)

This repo's work memory lives in sofar records under `.sofar/`.
1. ALL work state lives in sofar records — never in tool memory, scratch
   files, ad-hoc notes, or a message from another session. If it is worth
   keeping, it goes in the record.
2. Work that matches no existing initiative requires creating one first:
   run `sofar new <slug>` before proceeding.
3. Bindings (`.sofar/bindings.json`) resolve which record a session
   serves — the current git branch selects the initiative.

Session loop:
- START: the SessionStart hook has ALREADY injected the record above —
  goal, progress, next action, decisions, rejected approaches, and the
  next D/M ids (cite the decision you are about to log by that id). Do not
  call `sofar_get_state` to re-read it: that digest is the same
  projection rendered with fewer fields, so it can only tell you less.
  Reach for it only when the injected block is missing or truncated, or
  to read a DIFFERENT initiative. The files under `.sofar/` are
  projections of the same record: open one only for full text the block
  points to.
  On Claude Code, sofar's tools adopt this session from its own id: there is
  no start call. Elsewhere, call `sofar_start_session` first with the
  `session_id` from the injected "Session:" line — it pins which record
  your writes land in and attaches them to YOUR session.
- RE-HOME the moment the work turns out to belong to a DIFFERENT record
  than the one injected: call `sofar_start_session` with that
  `initiative` (plus the `session_id` from the "Session:" line).
  Passing `initiative` to any other tool routes ONE write; re-homing moves the SESSION,
  because `sofar_end_session` takes no `initiative` and always follows the home.
- PLAN, LINKS, DRIVING: each clause reaches you with the first prompt that
  needs it (a roadmap or spec, another record named, a drive asked for).
- DURING: work; the record is written once, at wrap-up. Keep track of what
  the session decides and changes — `sofar_end_session` carries all of it.
  One write cannot wait: when work you handed to a background agent or a
  workflow lands (you merge or accept it), mark its tasks done then — one
  `sofar_update_task` call, ids comma-separated (`"task_id":"m1,m2"`).
  Call `sofar_log_decision` mid-session only for a decision a concurrent
  session must see before you finish. A rule is worded as the operator
  worded it, with their exact words in `quote`. A rule that replaces an
  earlier one names it in `supersedes` ("D<n>"); one that replaces nothing
  says `"supersedes":"none"`, or sofar asks you to answer with
  `sofar supersedes D<n> <D<m>|none>`. A note or summary is WHY:
  files, commands, test outcomes and commits are captured by hooks and
  derived, never restated.
- BEFORE FINISHING: write back with ONE `sofar_end_session` call —
  summary and next action, plus the session's `decisions` (each as
  sofar_log_decision's arguments), `tasks` (status changes; a task the
  plan lacks, with its `title`), `phases`, `memories` (operational
  facts every later session needs: a release command, a failure mode and
  its diagnosis, a convention) and `notes`. The Stop hook blocks sessions
  that skip this.
<!-- /sofar:protocol -->

## Commit order
Write back BEFORE the final commit, then commit code and record together.
git and sofar commands are exempt from the record (record-hygiene D1), so a
write-back followed by a commit leaves the tree clean; committing first and
writing back after guarantees trailing dirt.
