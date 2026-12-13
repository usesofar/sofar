# Golden manifest (rust-core D11)

RE-RECORDED for **quieter-layer D9 and the ql-lines merge** (branch
ql-digest) from the TypeScript reference; the Rust core (release build)
reproduces them. 3 goldens move, for these reasons and no other: (a)
repo.session-start: a re-injection restates the rejected approaches that
bear on the focus (`Rejected approaches that bear on this work — do NOT
re-propose (k of n):`, §Digest composition); (b) syn.told-lines and
syn.surfacing: a re-injection renders no Git line, so it no longer seeds the
push state into the told set, and the first prompt after a compact tells it
once (`main @ ce11ce1, never pushed.`).

RE-RECORDED for **quieter-layer 2.1 and 2.2** (branch ql-digest) from the
TypeScript reference; the Rust core (release build) reproduces them. 11
goldens move (cell.calib-1, cell.round-1-sofar, repo.branch-elsewhere,
repo.link-disposition, repo.link-hold, repo.session-start, syn.budget,
syn.codex-host, syn.copies, syn.surfacing, syn.told-lines), for these reasons
and no other: (a) other records' rules render only when they bear on the
focus task or its files, under the header `… that bear on this work (k of
n):`, and the rest are counted in one `Not shown, scoped to …` line; (b) a
repo.md over its 600-char budget keeps only its bearing entries; (c) a
SessionStart `compact` or `resume` in a session that already had a digest
re-injects what changed since, plus the next action and the standing
constraints (quieter-layer D2), so 5 steps render the re-injection and drop
the commits notice. Every other output is byte-identical.

RE-RECORDED for **security-audit 3.2** (`syn.driven` only) from the
TypeScript reference. `sofar event append` now refuses every event type
whose writer is the driver, so steps 9 and 12 record that refusal (exit 1,
nothing filed) and a `before` hook seeds the lines `sofar drive` itself
writes. Every hook, statusline and status output after them is
byte-identical; only those two steps, the seeded lines in the record delta
and `sessions/sess-run-2.md` (registered by its own hook, not by the CLI)
moved. The Rust core delegates `event append` to the reference, so it
reproduces the refusal unchanged.

RE-RECORDED for **unverified-since-edit** (quick lane, main, 2026-11-13) from
the TypeScript reference; the Rust core (release build) reproduces them. A
session's derived activity line reads `tests_since_edit`, not `last_test`: a
session that edited files with no known test outcome since its last edit
renders `, unverified since last edit` (or `… (earlier tests pass|fail)` when
a run came before the edit) in place of `, tests pass|fail` or nothing. A
session killed before its write-back no longer hands on a pre-edit pass as
verification. 41 goldens move only on those Derived/Last-session lines, the
byte counts that carry them, and fixture sessions/<id>.md files the hook
re-renders with the new line (`rewritten` in the record delta).

EDITED for **context-ceiling 4.1** (lane branch …-4.1) by hand, not
re-recorded: the lane's permission surface runs no env-prefixed command. The
statusline's ctx segment now shows the context held in whole K, banded by the
`context` settings, so every `ctx 42%` (the fixture's 44,200 tokens) reads
`ctx 44K`, still green below the 150K default warn. `repo.statusline` steps
11–13 move their usage to the top level, where the cache meter reads it and
ctx does not, so their styled lines stay byte-identical; step 16 (zero usage)
gains `ctx 0K`; steps 24–25 are new (160K past the warn, 250K past the
ceiling with a stated window). Re-record with `SOFAR_CONFORMANCE_RECORD=1`
outside a lane to confirm; the Rust core is not yet compile-checked against it.

ADDED for **felt-latency L5a** (main) from the TypeScript reference; the Rust
core reproduces all 66 (with L8's `syn.gate-hold-once`). One new case, `syn.codex-host`: the codex 0.154.0
payload fixtures (test/fixtures/codex) run as a Codex shim runs them, `event
<hook> --host codex --root <dir>`, the shape the core now owns. No other
golden moved.

ADDED for **felt-latency L8** (lane) from the TypeScript reference; the Rust
core (debug build) reproduces all 65. One new case, `syn.gate-hold-once`: a
peer's uncaptured shell write inside a narrower window of the peer's than
this session's build no longer holds its stop (step 8); a covering run that
fails again with no edit between holds once, then reaches the operator with
one line saying so (step 13). No existing golden moved. The core installed
under ~/.local/share/sofar/core/current fails steps 8 and 13.

RE-RECORDED for **felt-latency L4** (main) from the TypeScript reference; the
Rust core reproduces all 64. Eleven goldens change one line each: the
tool-mode write-back hold now names the owing session (`call sofar_end_session
with session_id <id>`), so a write-back filed under another id settles in one
retry instead of re-holding every stop.

RE-RECORDED for **felt-latency L2** (main) from the TypeScript reference; the
Rust core reproduces all 64. `syn.gate-elsewhere` gains four steps: an edit
to a file no rule bears on leaves the covered rule covered, and a re-edit of
the governed file brings the ask back. Its edit steps and `syn.gate-coverage`'s
"Edit again" now write the file, as a real Edit does: the gate weighs each rule
by its files' mtimes. Three fold-parity goldens gain `recent_tests`.

ADDED for **felt-latency L3** (main) from the TypeScript reference; the Rust
core reproduces all 64. One new case, `repo.paged-clauses`: with a CLAUDE.md
carrying `PAGED_POINTER`, the prompt hook pages DRIVING, then PLAN and LINKS,
in once per context; a block that still says every clause, an ordinary
prompt and a Cursor payload get nothing; a long prompt's `P<n>` offer waits
for PLAN. No other golden moved: the repo fixture has no CLAUDE.md.

RE-RECORDED for **r4-fixes D65** (felt-latency L1, branch felt-latency-l1)
from the TypeScript reference; the Rust core reproduces every case. The
harness now runs every step under `SOFAR_TEST_GATE=hold`, the strict gate the
goldens always pinned, so none of them moved except `syn.surfacing`. That case
gains three steps after "gate: one ask per stop". With the variable unset, the
default gate's ask reaches the operator as a `systemMessage` and holds nothing.
A `PostToolUseFailure` of the covering test follows. Then, still under the
default, the failed run holds the Stop (exit 2), and the ask rides that hold.

ADDED for **r4-fixes H20** (main) from the TypeScript reference; the Rust
core reproduces all 63. One new case, `syn.gate-peer-capture`: a peer's
captured edit written inside this session's may-write window no longer holds
its stop; an uncaptured write in its next command does. The installed
0.37.0-rc.4 core fails step 7.

ADDED for **r4-fixes H17** (main) from the TypeScript reference; the Rust
core reproduces all 62. One new case, `syn.subagent-writeback`: a PreToolUse
for `mcp__sofar__sofar_end_session` carrying `agent_id` is denied with the
reason shown to the subagent; the lead's own and a subagent's add_note pass.
The installed 0.37.0-rc.4 core prints nothing for step 1.

RE-RECORDED for **drive-lanes 3.1** (main) from the TypeScript reference:
`argv.fast-path` only, whose `sofar event --help` gains `lease [options]`, the
lane lease hook (4 lines). sofar-core owns no new shape: `event lease` exits
64 and the TypeScript CLI answers it, so the native run prints the same help.

ADDED for **r4-fixes H15** (main) from the TypeScript reference; the Rust
core reproduces all 61. One new case, `syn.gate-elsewhere`: a `cd <HOME>/bench
&& bun test` run is logged with `elsewhere: true`, neither covers an edit here
nor becomes the suite asked for (the stop asks for `npm test`). RE-RECORDED
`syn.gate-windows`: its `cd <ROOT>/../w-elsewhere && make` now carries
`elsewhere: true` (2 lines); nothing else moved.

ADDED for **r4-fixes H18** (main) from the TypeScript reference; no golden
moved, and the Rust core reproduces all 60 (`SOFAR_CORE=target/release/sofar-core`).
One new case, `syn.gate-outside-root`: an edit in another repo
(`<HOME>/other-repo/src/stock.ts`) and one in a sibling checkout reached
through the root (`<ROOT>/../o-sibling/…`) no longer hold the Stop; the same
file under the root does. The installed 0.36.0-rc.3 core fails step 6.

ADDED for **r4-fixes H13** (main) from the TypeScript reference; no golden
moved, and the Rust core reproduces all 59 (`SOFAR_CORE=target/release/sofar-core`).
One new case, `syn.gate-windows`, the first on a real (unborn) repository so
the gate can ask git: a Bash write inside its own PreToolUse→PostToolUse
window holds; a peer's later edit no longer voids the passing run; a
backgrounded command that leaves the worktree first opens no window. The
installed 0.36.0-rc.3 core fails steps 11 and 14.

Re-recorded on **main** at the 0.39.0 merge-back (security-audit 3.6): main moves to `0.40.0-dev+trunk`, at or above
the newest tag with nothing published. The version string is the whole diff on `argv.fast-path` and
`open.O2-update-segment`.

Re-recorded on **main** at the 0.38.0-rc.1 merge-back (r4-fixes E2): main moves to `0.39.0-dev+trunk` (D14's
rule: at or above the newest tag, nothing published). `0.38.0-rc.1` is published, so keeping it let `npm ci` install
the registry core over the tracked shim. The version string is the whole diff on `argv.fast-path` and
`open.O2-update-segment`.

Merged on **main** at the 0.37.0-rc.2 merge-back (r4-fixes E2): main keeps
`0.38.0-dev+trunk`, so `argv.fast-path` and `open.O2-update-segment` keep
main's version.

Re-recorded on **release/0.37.0** for rc.2 (r4-fixes E2): rc.1's release run
stopped at `npm ci` before building anything, so rc.2 is the first published
0.37.0 candidate. The version bump is the whole diff on `argv.fast-path` and
`open.O2-update-segment`.

Re-recorded on **main** at the 0.37.0-rc.1 merge-back (r4-fixes E2): main
moves to `0.38.0-dev+trunk` (D14's rule: at or above the newest tag, nothing
published), and the version string is the whole diff on `argv.fast-path` and
`open.O2-update-segment`.

Re-recorded on **release/0.37.0** for rc.1 (r4-fixes E2) from the
TypeScript reference. The version bump is the whole diff: `argv.fast-path`
(`--version` is `0.37.0-rc.1`) and `open.O2-update-segment` ("you have
0.37.0-rc.1").

RE-RECORDED for **r4-fixes B5, D45** (main) from the TypeScript reference;
the Rust core reproduces all 58 (`SOFAR_CORE=target/release/sofar-core`).
`repo.session-start` and `repo.branch-elsewhere`: the session-strategy-bench
digest gains the elsewhere block (SPEC §Elsewhere block), two lines naming
the bench-refresh decision and the phase-lifecycle write-back that mention
it since its last write-back. That block is the whole diff.

RE-RECORDED for **r4-fixes D42/D43** (main) from the TypeScript reference;
the Rust core reproduces all 58 (`SOFAR_CORE=target/release/sofar-core`).
`syn.lineage`: step 11 starts a fresh `lin-committed` instead of reusing
`lin-route`, because a reused unregistered id now keeps its route pin (D43);
two new steps show the pin (the open tab keeps rec-07 when the last home moves
to rec-05) and D40 intact (a new tab opens on rec-05). `syn.carrier`: four new
steps for the intent carrier (D42) — a later prompt asking for `wave-b2`
moves the session, a mere mention moves nothing, `continue r4 fixes` appends a
`rehome` registration back, and the statusline follows.

Merged on **main** at the 0.36.0-rc.3 merge-back (r4-fixes 3.2): main keeps
`0.37.0-dev+trunk`, so `argv.fast-path` and `open.O2-update-segment` keep
main's version.

Merged on **main** at the 0.36.0-rc.2 merge-back (r4-fixes 3.2): main keeps
`0.37.0-dev+trunk`, so `argv.fast-path` and `open.O2-update-segment` keep
main's version; H3's held Stops arrive from release/0.36.0 as recorded there.

Re-recorded on **release/0.36.0** for rc.2 (r4-fixes 3.2): the version
bump is the whole diff on `argv.fast-path` and `open.O2-update-segment`.
H3's held Stops arrive from branch rc2 as recorded there.

RE-RECORDED for **r4-fixes H3** (branch rc2, D37) from the TypeScript
reference: every held Stop's stderr gains one last line, `Then end on one line
restating your answer: it is what the operator reads last.` That line is the
whole diff, 27 lines over 17 goldens. The Rust core reproduces them
(`SOFAR_CORE=target/release/sofar-core`, 58/58).

Re-recorded on **main** at the 0.36.0-rc.1 merge-back (r4-fixes 3.2): main
moves to `0.37.0-dev+trunk` (D14's rule: at or above the newest tag, nothing
published), and the version string is the whole diff on `argv.fast-path` and
`open.O2-update-segment`.

Re-recorded on **release/0.36.0** for rc.1 (r4-fixes 3.2) from the
TypeScript reference. The version bump is the whole diff: `argv.fast-path`
(`--version` is `0.36.0-rc.1`) and `open.O2-update-segment` ("you have
0.36.0-rc.1"). Wave B's goldens (B1 `syn.workmap`, B3 `syn.test-loss`, B14
`syn.carrier`) arrive from their branches as recorded there.

RE-RECORDED and ADDED for **r4-fixes B1** (Wave B, branch wave-b-b1; docs/SPEC.md
§Work map (r4-fixes B1, D16)), from the TypeScript reference. One golden moved:
`syn.merge-handles`, whose fixture touched `src/order/caps.ts` and whose case
creates it, so its first prompt now ends with the work map (`CAP:1`). One case
ADDED, `syn.workmap`: the map ranked by the prompt's words, each name once, a
missing file dropped, the budget filled; told once; `SOFAR_WORKMAP=off`. The
Rust core reproduces both (`SOFAR_CORE=… vitest run test/conformance`: 55
passed).

Re-recorded on **main** at the 0.35.0-rc.3 merge-back (r4-fixes 3.1): main
keeps `0.36.0-dev+trunk`, and the version string is the whole diff on
`argv.fast-path` and `open.O2-update-segment`. H5's ten Stop holds and
`syn.inline-writeback` arrive from release/0.35.0 as recorded there.

Re-recorded on **release/0.35.0** for rc.3 (r4-fixes H5) from the
TypeScript reference. The version bump is the whole diff: `argv.fast-path`
(`--version` is `0.35.0-rc.3`) and `open.O2-update-segment` ("you have
0.35.0-rc.3").

Re-recorded on **writeback-host-default** (from release/0.35.0 rc.2) for
r4-fixes H5 from the TypeScript reference: Claude Code writes back through
sofar_end_session by default. The ten Stop holds A1 re-recorded go back to
0.34's line, and `syn.inline-writeback` names `SOFAR_WRITEBACK=inline` on
its four Claude-shaped block steps. The Rust core passes them unchanged
(`SOFAR_CORE=target/release/sofar-core`, 54/54).

Re-recorded on **main** at the 0.35.0-rc.1 merge-back (r4-fixes 3.1). Main's
engine version is `0.36.0-dev+trunk` (r4-fixes D8's rule: a pre-release at or
above the newest tag that resolves to nothing published), and the version
string is the whole diff: `argv.fast-path` and `open.O2-update-segment`.
Re-recorded on **release/0.35.0** for rc.2 (r4-fixes H1/H2) from the
TypeScript reference. The version bump is the whole diff: `argv.fast-path`
(`--version` is `0.35.0-rc.2`) and `open.O2-update-segment` ("you have
0.35.0-rc.2").

Re-recorded on **release/0.35.0** for the rc cut (r4-fixes 3.1) from the
TypeScript reference. The version bump is the whole diff: two goldens changed,
each by one string. `argv.fast-path` (`--version` is now `0.35.0-rc.1`) and
`open.O2-update-segment` ("you have 0.35.0-rc.1").

RE-RECORDED at the **0.35.0 integration** (release/0.35.0, A9 onto A1–A4, A8,
A10): three goldens recorded on other branches move for one reason, A9's
ranking (guarded rules on the focus task's files lead Standing constraints):
`syn.check-bound` (A8), `syn.told-lines` (A4) and `syn.copies` each list
D1·984a first. The Rust core reproduces every one (`SOFAR_CORE=… vitest run
test/conformance`: 54 passed). No other golden moved.

RE-RECORDED and ADDED for **r4-fixes A9** (0.35.0 Wave A, branch
wave-a-a9; docs/SPEC.md §Cursor host and §Digest composition), from the
TypeScript reference. Four goldens moved, each only in a SessionStart digest's
Standing constraints order, byte length unchanged: the rules whose `path:`
guard binds the focus files now lead, oldest first (`cell.smoke-4-sofar` D3
before D6; `syn.copies` and `syn.surfacing` D1 first; `syn.guards` D1 first).
One case ADDED, `syn.cursor-debt`: a Cursor read of a guarded file (the
notice), its edit (the bound line, the rule in its words), the same path
again (nothing), `SOFAR_CURSOR_DEBT=off` and Claude Code (the notice alone),
a Cursor sessionEnd filing the test gate's ask as a note and then the close,
a second sessionEnd (nothing), Claude's SessionEnd (the close alone), and the
next digest showing the note under `Notes since write-back`.

RE-RECORDED at the **0.35.0 integration** (release/0.35.0, A8 onto A4):
`syn.check-bound`, recorded by A8 on v0.34.1, moves by two lines and for one
reason: A4's told set is seeded from the SessionStart digest (r4-fixes D10),
which already showed both guarded rules, so steps 3 and 6's PostToolUse lines
name each rule by handle as "the standing rule in your context" instead of
quoting it again. The Rust core reproduces it (`SOFAR_CORE=… vitest run
test/conformance`: 53 passed). No other golden moved.

RE-RECORDED and ADDED for **r4-fixes A8** (Wave A, branch wave-a-a5-a8 off
v0.34.1; docs/SPEC.md §Decision checks, §Link disposition, §Supersede-target
integrity), from the TypeScript reference. One new case, `syn.check-bound`:
the guards fixture's D1 takes its check by `check_bound` (what `sofar bind`
appends), keeps its handle, the Stop gate asks `[guards D1·984a]` to run the
bound test after an edit it governs and is covered once it passes, and the next
digest still says `Next ids: D4`. Four goldens moved, for these reasons only:
- `repo.link-disposition`, `repo.link-hold`: the write result's pending/held
  line gains slot-diff's version clause (`— D3·<SFX> looks like a new version
  of D1·1x01`, with the changed slots when the match is exact).
- `repo.lessons`, `syn.lessons-cut`: the lexicon tier's artifact hashes, same
  sizes — every index file embeds INDEX_SCHEMA_VERSION, bumped 12 → 13 so a
  tier built before `check_bound` existed is rebuilt.
A5 (current-only agent views) touches no hot-path surface. No previous set is
kept.

ADDED for **r4-fixes A10** (session identity and binding stability, branch
wave-a-a10-a3) from the TypeScript reference; the Rust core reproduces it
(`SOFAR_CORE=… vitest run test/conformance`). One new case, `syn.lineage`, on
the `many` fixture (main → rec-03; sess-elsewhere homed in rec-10; rec-13
done): a title naming an open record routes an unregistered id there and its
first edit registers it with no parent; a done record's title and
`SOFAR_LINEAGE=off` leave the branch's route; `/clear` leaves a baton at
SessionEnd and the new id takes it, its first registration carrying
`continues`; the registry's `formerNames` and a resumed transcript's prompt
fingerprint each place a new id in the parent's home; the worktree's
`last-home.json` outranks the committed binding (and `SOFAR_LASTHOME=committed`
does not); and two live registry peers homed apart give the contested line.
Every other golden is byte-identical. No previous set is kept.


RE-RECORDED and ADDED on **wave-a-a2-a4** for **r4-fixes A4** (the told set,
hook-line epochs, the recall cap, PostToolBatch, per-segment reads) from the
TypeScript reference; the Rust core reproduces every golden. One new case,
`syn.told-lines`: the digest seeds the told set, a PostToolBatch tells two
reads as one block and marks the session so its PostToolUse only captures,
the same rule on another file is not told again, another session gets the
rule whole once, `SOFAR_TOLD_LINES=off` is 0.34's, and a compaction re-arms
the push and debt lines. 19 goldens moved, for these reasons and no other:
- (a) the prompt hook's push line is told once per push epoch, and the
  session start's Git line is its first telling, so a first prompt after a
  session start no longer repeats it (cell.calib-1, cell.round-1-sofar,
  cell.smoke-4-drive, cell.smoke-4-sofar, repo.branch-elsewhere,
  repo.drive-reach, repo.hook-lifecycle, syn.driven, syn.many,
  syn.merge-handles, syn.unicode, syn.lessons-cut); the debt nudge is told
  once per band (syn.lessons-cut);
- (b) an entry is told once per context on any path, and a guard the digest
  holds is told as its binding without the rule's text again (syn.guards,
  syn.surfacing, syn.merge, repo.hook-lifecycle);
- (c) the recall block is capped — one line an entry, the rule only, nothing
  the digest holds (syn.recall), and the told files the lessons cases dump
  carry the new keys (repo.lessons);
- (d) a whole-file read heading a pipeline inside a compound command is
  rewritten on its own (syn.read-gate: the old "a pipe is left alone" step,
  three new steps around it);
- (e) `sofar event --help` lists the new `post-tool-batch` subcommand
  (argv.fast-path).
Every other golden is byte-identical. No previous set is kept.

RE-RECORDED on **wave-a-a2-a4** for **r4-fixes A2** (host-compiled
payloads, 0.35.0 Wave A) from the TypeScript reference; the Rust core
reproduces it. One golden moved: `repo.session-start`, the step "a Cursor
payload never gets a title" — Cursor's digest is now capped at 3,000 chars
(Claude Code keeps 6,000), so its block keeps less of the record and its
Session and Git lines are protected at the cut. Every Claude Code step is
byte-identical. No previous set is kept.

RE-RECORDED and ADDED for **r4-fixes A1** (0.35.0, branch wave-a-a1; docs/SPEC.md
§In-band write-back), from the TypeScript reference; the Rust core reproduces
every one (`SOFAR_CORE=… vitest run test/conformance`: 292 passed). Ten goldens
moved, each by one line and for one reason: the Stop hold of a session that
owes a write-back now asks for the block first — `Write back to the sofar
record before finishing: end your reply with a ```sofar block —
{"summary":"…","next_action":"…"} plus any tasks, decisions, memories, notes —
or call sofar_end_session.` (cell.calib-1, cell.round-1-sofar,
cell.smoke-4-drive, cell.smoke-4-sofar, repo.hook-lifecycle, syn.baseline,
syn.corrupt, syn.guards, syn.merge, syn.surfacing). One new case,
`syn.inline-writeback`: a block that is not JSON gets one repair ask and files
nothing; the held Stop files the repaired block; the same reply at SessionEnd
files nothing twice; `SOFAR_WRITEBACK=tool` reads no block and holds with
0.34's line; a Cursor sessionEnd files the block its transcript ends with. On
the native leg every step that may carry a block is the TypeScript engine's,
handed back by the core. No previous set is kept.

Re-recorded on **main** at the 0.34.1 merge-back (r4-fixes 0.1, U2). Main's
engine version is `0.35.0-dev+trunk` (r1-fixes M7's `+trunk`, on the next
minor's pre-release so the pinned `@sofar.sh/core-*` resolve to nothing
published), and the version string is the whole diff: `argv.fast-path`
(`--version` is `0.35.0-dev+trunk`) and `open.O2-update-segment` ("you have
0.35.0-dev+trunk"). No previous set is kept.

Re-recorded on **release/0.34.1** (the hotfix cut, r4-fixes 0.2) from the
TypeScript reference. The version bump is the whole diff: two goldens
changed, each by one string. `argv.fast-path` (`--version` is now
`0.34.1`) and `open.O2-update-segment` (the update notice's "you have
0.34.1"). No previous set is kept.

RE-RECORDED on **release/0.34.1** (the hotfix integration, r4-fixes 0.2) at
the merge of hotfix/u5 into hotfix/u1+u3+u4+u8, from the TypeScript reference.
Two goldens moved, each because U1 and U5 both touch the same Stop-gate line
and neither branch's golden holds the other's change:
- `syn.surfacing` step 18: U1's fold (the two asks on `bun test` in one line,
  one command) with U5's suffixed handles (`[surf D1·984a]`, `[surf D9·<SFX>]`).
- `syn.gate-coverage` (U1's case): every handle U5 suffixes — the digest's
  decisions and standing constraints, the PostToolUse guard notices, the gate
  asks and failure line, and the decision shards' heads (D1–D4, +6 or +7
  bytes each). No coverage verdict moved.
U4's `syn.read-gate` and every U5 golden pass unchanged on the integrated
tree. No previous set is kept.

RE-RECORDED and ADDED for **r4-fixes U5** (0.34.1, branch hotfix/u5; docs/SPEC.md
§Merge-stable handles), from the TypeScript reference; the Rust core
reproduces every one (`SOFAR_CORE=… vitest run test/conformance`: 290 passed,
the 10 perf and real-log skips as before). One new case, `syn.merge-handles`:
round 4's r1 merge in miniature. A branch files its guarded, checked rule as
D3; Stop's gate names `[baseline D3·q58n]`; main's own D3 arrives by union
merge, earlier by id; the gate then names `[baseline D4·q58n]`, the same rule
by the same suffix; the next digest lists main's `D3·n13m` and the branch's
`D4·q58n` apart; and a prompt citing the pre-merge `D3·q58n` recalls the
branch's rule, not main's D3. 29 goldens moved, for these reasons and no
other:
- (a) every agent-facing decision handle is check-suffixed: the SessionStart
  digest (window, ledger, standing constraints, other records' rules, pending
  links, merge block), PostToolUse notices, the guard-crossed, lesson and
  recall lines, Stop's gate, check and link lines, `sofar status`'s
  constraints, and the record bytes a run writes (decisions.md's
  `superseded by`/`supersedes`, the shard heads `D<n>·<sfx> — <date>` and
  their `supersedes:` lines);
- (b) the longer handles cost room under fixed budgets: a capped digest keeps
  fewer ledger or window lines or clips its tail earlier (cell.round-1-sofar,
  repo.branch-elsewhere, syn.budget), and a lesson line clipped at its budget
  keeps 5 fewer chars of text (repo.lessons).

argv.fast-path, cell.calib-1, cell.round-1-sofar, cell.smoke-4-drive,
cell.smoke-4-sofar, open.O2-update-segment, open.O4-styled-status,
repo.append, repo.branch-elsewhere, repo.drive-nudge, repo.drive-reach,
repo.hook-lifecycle, repo.lessons, repo.link-disposition, repo.link-hold,
repo.peers, repo.prompt-capture, repo.session-start, repo.status,
syn.baseline, syn.budget, syn.copies, syn.guards, syn.lessons-cut, syn.merge,
syn.no-git, syn.recall, syn.surfacing, syn.unicode. Every other golden is
byte-identical. No previous set is kept.

RE-RECORDED on **hotfix/u1** for **r4-fixes 0.2** (U1b, Codex outcomes):
`syn.gate-coverage` gains four Codex steps (`--host codex`). An apply_patch
edit of the guarded file and a write-back come first. Then a `bun test
tests/rules` run arrives whose PostToolUse carries its output text and no exit
status, as codex 0.160.0 sends it. Last, a Stop that exits 0 with one
`systemMessage` line: the two asks cannot be verified on this host, and the
stop is not held. Codex hooks are TypeScript's in both legs (the core hands
`--host codex` back), so the Rust core reproduces it unchanged. No other golden
moved.

ADDED and RE-RECORDED on **hotfix/u1** (from v0.34.0) for **r4-fixes 0.2**
(U1, the Stop gate's coverage): one new case, `syn.gate-coverage`. A bare
word in a test command that names a path on disk is an argument, so a green
`bun test tests/rules` covers the asks for the two files under it, while
`bun test tests/unit` (a sibling) and `bun test tests -t holds` (a test-name
filter) cover nothing; the two asks on the runner fold into one line with one
command (`bun test tests/rules`); a run before the latest edit never covers; a
failed bare `bun test` after it is one failure line for both rules; a green
bare `bun test` covers every ask, the repo's `test/` directory
notwithstanding. One golden moved: `syn.surfacing` step 18, whose two asks on
`bun test` (the suite's and D9's file) now fold into one line that names both
rules and runs `bun test`. The Rust core reproduces every golden
(`SOFAR_CORE=… vitest run test/conformance`: 285 passed). No previous set is
kept: nothing else changed.

Re-recorded on **release/0.34.0** (stable, from tag v0.34.0-rc.5) from the
TypeScript reference. The version bump is the whole diff: two goldens
changed, each by one string. `argv.fast-path` (`--version` is now
`0.34.0`) and `open.O2-update-segment` (`you have 0.34.0`), both
previously `0.34.0-rc.5`. Every other golden is byte-identical.

Re-recorded on **release/0.34.0-rc.5** (from main ac8d5b17) from the
TypeScript reference. The version bump is the whole diff: two goldens
changed, each by one string. `argv.fast-path` (`--version` is now
`0.34.0-rc.5`) and `open.O2-update-segment` (`you have 0.34.0-rc.5`), both
previously `0.33.0-rc.2+trunk`. Every other golden is byte-identical, and
the entries below keep the versions they were recorded against, which is
what makes them history.

RE-RECORDED for **memory-lead 4.3 part A** (D45, the index-and-shard layout):
25 goldens moved, for three reasons and no other.
- (a) The digest's pointers name shards: `Recent decisions (…; full text in
  decisions/D<n>.md):` and `Memory (…; full text in memory/M<n>.md):`. This
  moves every golden that renders a session start (`argv.fast-path`, the four
  cells, every `repo.*` and `syn.*` listed below).
- (b) The record bytes a run writes: decisions.md, memory.md and plan.md as
  indexes, plus brief.md and the shards decisions/D<n>.md, memory/M<n>.md and
  phases/P<k>.md as added files in the record delta.
- (c) A lesson line's `full text in decisions/D<n>.md` (`repo.lessons`,
  `syn.lessons-cut`).

argv.fast-path, cell.calib-1, cell.round-1-sofar, cell.smoke-4-drive,
cell.smoke-4-sofar, repo.append, repo.branch-elsewhere, repo.drive-nudge,
repo.drive-reach, repo.hook-lifecycle, repo.lessons, repo.link-disposition,
repo.link-hold, repo.peers, repo.prompt-capture, repo.session-start,
syn.baseline, syn.copies, syn.guards, syn.lessons-cut, syn.merge, syn.no-git,
syn.recall, syn.surfacing, syn.unicode. The Rust core reproduces every one
(`SOFAR_CORE=… vitest run test/conformance`: 284 passed). No previous set is
kept.

ADDED for **memory-lead 4.3 part C** (D39, D42, the raw-read rewrite): one new
case, `syn.read-gate`. A whole-file `cat` of plan.md, decisions.md and memory.md
is rewritten to `sofar read --session …` in Claude Code's PreToolUse form, the
call's other input kept; `head -n 40` of events.jsonl from a subdirectory too;
Cursor gets its own `{permission, updated_input}` form. A grep, a pipe, the Read
tool and `SOFAR_READ_GATE=off` pass untouched. One golden moved: `argv.fast-path`,
whose `sofar event --help` listing gains the `pre-tool` subcommand.

ADDED and RE-RECORDED for **memory-lead 4.3 part B** (D25, recall at the
first prompt): one new case, `syn.recall`. A session's first prompt,
unregistered, gets the recall block (the decision it names by handle first, then
the BM25 matches, and at most 3 memories); the next prompt gets none; a
compaction re-arms it; a prompt that names nothing leaves it armed;
`SOFAR_RECALL=off` and Cursor say nothing. One golden moved: `repo.lessons`,
whose first prompt now carries the recall block after the lesson line, and whose
told set gains the `recall prompt` key. No previous set is kept: nothing else
changed.

ADDED and RE-RECORDED for **r3-fixes 2.11** (D19, D20; merges and memories at
the point of use): one new case, `syn.merge`. Its first step replaces the
skeleton `.git` with a real repo holding round 3's S18 merge in miniature
(wt-15 clean, wt-16 and wt-17 conflicting on `src/db.ts`, the conflict
committed as the bench commits it), every git date pinned so every sha is too,
and seeds the baseline record with a pre-merge session that ran `bun test`
green, a guard on `src/db.ts` and two memories naming it, the first replaced.
The session start renders the protected merge block (the three merges, the
file holding markers, the guard and the unreplaced memory, the suite); a Read
surfaces the memory beside the guard; Stop carries the merge ask in the
write-back block and holds the written-back session on its own, once; the
next start renders the receipt; `SOFAR_MERGE_BLOCK=off` and
`SOFAR_SURFACE_MEMORIES=off` each silence their part; a green `bun test`
spends the receipt. Four goldens moved: `repo.hook-lifecycle` and
`repo.drive-reach`, where memories of this repo's record that name
`core/fold.ts` and `cli/event.ts` now join the overflow count ("…and 3 more
decision(s) and 4 more memories"); `repo.lessons` and `syn.lessons-cut`, whose
lexicon artifact hashes move with INDEX_SCHEMA_VERSION 12 alone. No previous
set is kept: nothing else changed.

ADDED and RE-RECORDED for **r3-fixes 2.6** (D18, supersede-target
integrity): one new case, `repo.link-hold`. A rule naming D1 is taken and
the write result names what it retired (`retires`); a second rule naming D1,
already replaced by D3, is held (D1 stays in force, D3 is offered); a
suffixed handle naming nothing is refused; `D2·ea2q` resolves and is stored
bare. Stop asks the held link, `SOFAR_LINK_ASK=off` silences it, the next
digest lists it, and `sofar supersedes D4 none` answers it. decisions.md now
leads every entry with its check-suffixed handle, so every golden whose run
regenerates projections moved: each decisions.md line in a record delta gains
`D<n>·xxxx`, and cases whose fixture decisions.md predates the handle now show
it rewritten in full. The harness masks a suffix derived from a run-minted
ulid as `<SFX>` (README), collecting the run's ids from every file of the
delta before rendering it. fold-parity adds FP-23-link-hold with its
render-parity golden, and every render-parity golden's `decisions` section
moved the same way. No previous set is kept: nothing else changed.

ADDED for **r3-fixes 2.5** (D15, the link disposition): one new case,
`repo.link-disposition`. A rule appended naming nothing it replaces is stamped
with the bound record's two rules (the write result names them), the session
writes back, and Stop still asks it, once; `SOFAR_LINK_ASK=off` silences that;
the next session's digest lists the pending link; `sofar supersedes D3 D1`
answers it and Stop passes. fold-parity adds FP-22-link-disposition with its
render-parity golden. One existing golden moved, in one line: `syn.surfacing`'s
2.10 rule ("Keep the legacy tree frozen.") now passes `"supersedes":"none"`,
so its gate steps still test the gate alone. Only that step's argv line
changed: the writer strips "none", so the stored payload is byte-identical.
The pre-existing stray text inside the shuffle doc comment in fold-parity
cases.ts is removed (no case moved).

ADDED for **r3-fixes 2.9** (D6, the brief by reference), on main 0d5d074: one
new case, `repo.prompt-capture`. A long prompt from an unregistered session is
filed in the private prompt buffer as P1 and offered by id; a short one is
filed silently as P2; the same prompt again keeps its id; `SOFAR_PROMPT_CAPTURE=off`
and the clone's `off` marker each file and say nothing. Each step's artifact is
the session's buffer file (under the scratch home, outside the record delta).
A seeded P1 is kept through `event append --type brief_appended` as dated,
scrubbed text, and an uncaptured P7 is refused. fold-parity adds
FP-21-brief-appended, with its render-parity golden. No existing golden moved:
every other prompt in the suite is shorter than the 100-unit offer threshold.

EXTENDED for **r3-fixes 2.10** (D10, the Stop test gate; memory-lead D37), on
main 2064387: `syn.surfacing` gains six steps after "stop: the block carries
the checks". A rule whose check is a test (`bun test test/legacy.test.ts`)
guards the legacy tree, sess-a writes back, and Stop still holds it with the
ask line. `stop_hook_active` releases it once, and a passing `bun test` releases
it. The steps after those (unbound read, status) move only by the new
decision: D9 in the standing constraints and the record delta. No other golden
moved. fold-parity re-recorded FP-09 (its session now carries
`tests_since_edit`, each entry with the `ts` its run finished at) and added
FP-20-tests-since-edit. Two more `syn.surfacing` steps run from `src/legacy`
(r3-fixes 2.12, the new per-step `cwd`): an Edit lands in the record above,
and Stop holds the session again. No previous set is kept: nothing else
changed.

Re-recorded from the TypeScript reference for **session-naming D2**, on
main d3fcbfa: every session title sofar proposes now ends in ` #<tag>` — the
first four ASCII alphanumerics of the session id, lowercased — so sessions
on one record and task stop sharing a name. 31 goldens moved, each only in a
`sessionTitle` value; no context, record or exit byte changed. The previous
set is kept as `golden-d3fcbfa-pre-session-tag/`. Verified against
`target/release/sofar-core` through the stub (`SOFAR_CORE=`): 250/250.

ADDED for **linked-context 1.3** (D9), on linked-context 8a7af2d: eight
`syn.travel-*` cases over the new `travel` synthetic fixture, one home
record per scenario (open wait, resolved wait, dangling handle, supersession
chain, cap overflow, cycle, no links, quiet links). No existing golden
moved. Six are written AHEAD of the code (`ahead: 'linked-context 5.1'`):
seeded from the TypeScript reference, then the Travel block hand-inserted
from SPEC §Travel block. Until 5.1 lands the suite checks the reference
equals each golden with the block cut out, and NOT the golden whole.
`syn.travel-no-links` and `syn.travel-quiet-links` are plain recordings —
their contract is zero bytes, today's digest exactly.

Re-recorded from the TypeScript reference for **session-naming 1.1/1.2
(D1)**, on top of main 26b37e1: every SessionStart and UserPromptSubmit
whose payload names no `session_title` now hands Claude Code the session's
title (`<slug> <focus task id>`), so its stdout is the one-line
`{"hookSpecificOutput":{"hookEventName", "additionalContext"?, "sessionTitle"}}`
object instead of the plain block — the block itself is unchanged inside
`additionalContext`. 22 goldens moved for that reason alone; `repo.append`,
`repo.status`, the fold and render parity sets and every non-hook case are
byte-identical. `repo.session-start` gains six steps pinning when the title
is withheld (the operator's own title, another folder's derived name, a
slug-shaped title of no record here, a Cursor payload) and when it is
replaced (this cwd's derived name, a title of ours on another record);
`repo.hook-lifecycle` gains the operator-titled silent prompt. The previous
set is kept as `golden-26b37e1-pre-session-title/`. Verified against
`target/release/sofar-core` through the stub (`SOFAR_CORE=`): 32/32.

Re-recorded from the TypeScript reference at **agents-parity a2680069**
(agents-parity 3.5, D14: the first explicit-session append registers the
session). Three goldens changed, each gaining one session_started line
(`tool` = the `--source` name) ahead of the append and the session's
`sessions/<id>.md` projection in the record delta: `repo.append` (the
`explicit slug` step, session conf-cli), `syn.driven` (`a handoff lands`,
session sess-run-2) and `syn.lifecycle` (`append to the empty record`,
which now names its own session, sess-writer, so the unbound-branch steps
after it still meet a session homed nowhere — before this the step joined
the hooks' pointer session, which D14 would have homed on never-written).
Every other golden is byte-identical. The previous set is kept as
`golden-359748b-pre-3.5-register/`.

Re-recorded for **drive-visibility 3.7** (the rewake hook): `argv.fast-path`
gains four lines, the `sofar event drive-await` entry in the hook help. No
other golden changed — the hook is wired by `sofar init`, which the goldens
do not run.

Re-pinned to **main 23243e8** (rust-core merge 74011d7: memory-lead 3.1,
the repo-wide BM25 lexicon tier, 3ee5e98). No existing golden moved:
every existing prompt is `continue`, which reaches no lesson on either
path. Two cases were ADDED and recorded from the TypeScript reference
(rust-core 2.11, D29):
- `repo.lessons` (fixture `records/repo`) covers the lessons line over the
  real record. It shows decided, ruled out and noted before, another
  record's `<slug> note <date>` handle, told once per session with the
  runner-up taking the slot, and the `SOFAR_LESSONS=fold` and `=off` arms.
  Its two artifacts hash every `lexicon*.json` with the gen masked, plus
  the told set, so the tier's bytes are pinned too.
- `syn.lessons-cut` (fixture `baseline` plus a `cutoff` record written by
  the step) puts one decision exactly on the corpus floor, 2·ln 6, and
  exactly on LESSON_OVER_SHARE, 0.5. That covers ruled out versus decided
  at the cut, and one rare term not counting as a lesson. It also covers a
  stale shard: the fold answers and the table is dropped, and the next
  prompt rebuilds all three parts.

Re-pinned to **main ce2f9f2** (rust-core merge 47d5a44: drive-visibility
3.3). `syn.driven` gained five statusline steps, re-recorded from the
TypeScript reference: the drive segment with no lock (`drive 1.2 liveness
unknown`), a free lock (`drive gone`, styled and plain), a stop since the
session began (`drive closed`), and none for a session that began after the
stop. Every other golden is byte-identical.

Still at **main a4f270a**: two more cases ADDED, recorded from the
TypeScript reference (rust-core D29), with no existing golden moved:
`syn.driven` (synthetic fixture `driven`: drive-visibility 3.2's prompt
drive line, speaking only on news, with no lock, a free lock, a stop, and
under a driven session's nudge env; 2.2's resumed run and its in-force stop
request; 2.3's liveness fates in `sofar status`) and `syn.copies` (fixture
`surfacing` plus two linked worktrees made under the scratch home by the
step: branch-visibility 3.3's SessionStart notice and 1.1–2.3's union
fold in `sofar status`, including a record held only on another worktree).

Re-pinned to **main a4f270a** (rust-core merge cc14741: memory-lead 2.8
and drive-visibility 3.2). No existing golden moved: no fixture carries a
stamped supersession or a driven run. One case was ADDED and recorded from
the TypeScript reference: `syn.surfacing` (synthetic fixture `surfacing`,
rust-core D29). It is the conformance proof of read-time surfacing
(memory-lead 2.1: Read, Grep and shell reads, the three tiers, told-set
suppression and its reset on compact, stored-relevance order, the overflow
line, qualified handles with no record bound, apply_patch), repo-wide rules
with a restated rule (2.2), and decision checks in the Stop block (2.3: an
approved failing check with its hint, an approved passing one, an
unapproved one).

Re-pinned to **main 72146d9** (rust-core merge 9614860), the first trunk
target: rust-core tracks trunk continuously now, instead of RC tags
(rust-core D29). Re-recorded from the TypeScript reference
on Node 24. Six goldens changed:
- argv.fast-path: `--version` is `0.33.0-rc.2+trunk` (r1-fixes M7), and the
  post-tool help names apply_patch and read-time surfacing (agents-parity
  2.1, memory-lead 2.1).
- open.O2-update-segment: `you have 0.33.0-rc.2+trunk`.
- repo.hook-lifecycle, syn.guards: PostToolUse notices are fact-form ("<path>
  is governed by [<handle>], a standing rule: … Work against it needs a
  decision that supersedes <handle>."), and a decision that names a file
  surfaces on its edit (memory-lead 2.1, 7cfde43).
- repo.session-start, repo.branch-elsewhere: every digest carries
  "Repo-wide rules from other records (…)" after its own standing
  constraints, or the one-line pointer when its own rules fill the budget
  (memory-lead 2.2, d63f815).
Every other golden came back byte-identical. The previous set is kept as
`../golden-2baf63e-rc.2/`.

Re-pinned to **r1-fixes v0.33.0-rc.2 (cf8c117)**, merged into rust-core and
re-recorded from the TypeScript reference on Node 24. Only the version moved:
argv.fast-path (`--version`) and open.O2-update-segment (`you have
0.33.0-rc.2`). Every other golden and every synthetic fixture came back
byte-identical, which is the proof that rc.2's fold change (4d21c26, an O(1)
session lookup for r1-fixes D18) changes no behaviour. The previous set is
kept as `../golden-b72624c-rc.1-version/`. One more change landed just
before the re-pin (88a5c96): syn.lifecycle's two "Recent quick work" lines
now read `<DATE>` where they held their recording day. The harness masks a
bare `YYYY-MM-DD` only when it falls on one of the run's own UTC days, so the
golden no longer fails on every later day; the bytes before that change are
in c7ca489. Verified 27/27 on the reference and 27/27 through the stub
dispatching to `target/release/sofar-core`, with the core's fold mirroring
4d21c26. Fold-parity is 39/39 and render parity passes. Direct mode fails
the same 11 hand-back cases with and without the mirror (D29/D31).

Runtime-neutral since **rust-core D37** (after 17817db): the harness masks
V8's JSON.parse position suffix (` (line N column M)`, Node ≥22) down to
`in JSON at position N`, so repo.append and syn.lifecycle lost that suffix in
their `--payload '{'` step and every golden now means the same bytes on Node
20 and Node 24. No other byte moved; the reference and the stub-dispatched
core both pass 27/27.

Re-recorded from the TypeScript reference at **rust-core 17817db** (the
wave-a merge: memory-lead Wave A 1.1–1.3 — D2 rule quote, D3 host-neutral
Session line, D4 digest composition with the 6,000-unit cap — plus the
r1-fixes work wave-a carried: the per-worktree session pointer L09/D29–D30,
the unbound `sofar status` orientation L10/D28, the silent-reversal refusal
D31, phase resolution D32, and the Cursor hook dialect 6.3–6.6/D34). 17
goldens changed, every one for those reasons: every session-start digest is
recomposed (next task first, memory and repo memory yielding, constraints
last, `Session: … — adopted on Claude Code; else pass to
sofar_start_session.`); `event append` without `--session` now joins the
worktree pointer the hooks wrote (repo.append, syn.lifecycle …), and its
JSON names the session it chose; the unbound `status` case orients with the
most recently active initiative and the listing at exit 0 (syn.no-git);
`argv.fast-path` carries the new `--session` help text. Changed:
argv.fast-path, cell.calib-1, cell.round-1-sofar, cell.smoke-4-drive,
cell.smoke-4-sofar, repo.append, repo.branch-elsewhere, repo.session-start,
repo.status, syn.baseline, syn.budget, syn.corrupt, syn.guards,
syn.lifecycle, syn.many, syn.no-git, syn.unicode. Unchanged: open.O2,
open.O4, open.O5, repo.drive-nudge, repo.hook-lifecycle, repo.peers,
repo.statusline, syn.no-record, and the fixture-only entries. The previous
set is `../golden-17817db-pre-wave-a/`. Verified 27/27 on the reference and
27/27 through the stub dispatching to `target/release/sofar-core` (memory-lead
1.4); in D29 direct mode the binary hands the unbound-status steps back with
exit 64 (rust-core D31), so those two cases pass only through the stub.

Re-recorded from the TypeScript reference at **rust-core 6af34c4** (engine
sources unchanged on the hot path since the d9b2878 verification below; the
recording tree carries rust-core 3.1–3.3 and 1.6) for ONE reason, harness
portability, found by the first Linux CI run (draft PR #2, rust-core 3.2):
`<ROOT>` is now the PHYSICAL scratch path (`realpathSync`), and every byte
count in a record-delta header is computed over the masked text. Before this,
macOS's `/var` → `/private/var` symlink put every `<ROOT>`-substituted hook
path OUTSIDE the child's physical root, so the goldens held the absolute-path
branch of `relative(root, path)` — a branch Linux never takes — and counts
that embedded the recording machine's tmpdir length. 16 goldens changed, all
for that reason and only in those bytes: guard notices and stored paths are
now relative to the root (`packages/engine/src/core/fold.ts`, not
`<ROOT>/packages/…`), and the `appended N bytes` / `added, N bytes` counts
shrank by the masked prefix. Changed: cell.calib-1, cell.round-1-sofar,
cell.smoke-4-drive, cell.smoke-4-sofar, repo.append, repo.branch-elsewhere,
repo.drive-nudge, repo.hook-lifecycle, repo.peers, syn.baseline, syn.corrupt,
syn.guards, syn.lifecycle, syn.many, syn.no-git, syn.unicode. Unchanged (11):
argv.fast-path, open.O2-update-segment, open.O4-styled-status,
open.O5-commit-trailer, repo.session-start, repo.status, repo.statusline,
syn.budget, syn.no-record, and the two fixture-only entries. The previous set
is kept as `../golden-4077c9a-symlinked-tmp/`. Verified 27/27 on the
reference under both a symlinked and a physical tmpdir, and 27/27 through
the stub dispatching to `target/release/sofar-core`.

Verified byte-unchanged against the TypeScript reference at **r1-fixes
d9b2878** (3.2 decision retirement, D25, and 5.2 code-unit string order, D26,
merged into rust-core after 2.4): every golden below is identical, so the
set stands as recorded. The entries that follow describe the last re-record.

Recorded from the TypeScript reference at **r1-fixes 4077c9a** (sofar.sh
0.33.0-rc.1 sources plus r1-fixes 5.1 and 2.5 — the incremental fold and
automatic outcome capture, D24 — and main's self-improve 1.1–3.3; @sofar/schema
0.10.0 with the optional `ok`/`exit` outcome fields and the four
`suggestion_*` types), merged into rust-core with the engine sources
byte-identical to 4077c9a outside `.sofar/`. Fixtures unchanged (this
repository's record at 7535e75, four cells, seven synthetic builders).

Previous sets: `../golden-0.33.0-rc.1/` — the same cases at r1-fixes
179b8fd (the RC as shipped; its own MANIFEST.md explains the 0.32.0 → RC
changes) — and `../golden-0.32.0-as-shipped/` (rust-core at 7535e75).
9 of 25 goldens are byte-identical between the RC set and this one:
open.O2-update-segment, open.O4-styled-status, open.O5-commit-trailer,
repo.append, repo.session-start, repo.status, repo.statusline, syn.budget,
syn.no-record.

## Changed goldens (16) and why

Every change below is one of two intentional r1-fixes 2.5 / self-improve
1.2 behaviours; no golden changed for any other reason:

- **(a) outcome capture** — PostToolUse now appends `file_touched` /
  `command_run` with `"ok":true` (self-improve D2; `exit` only when the host
  gives a number, which no fixture step does), so every hook-appended
  mechanical event gains 10 bytes and the record delta's byte counts move
  with it. Fixture lines are untouched.
- **(b) derived outcomes in the session projection** (D24) — a session
  whose captured commands include a test-shaped one with a known `ok`
  renders `, tests pass` on its `Derived:` line and a `Last test: pass — <cmd>`
  line in `sessions/<id>.md`.

| golden | reason |
| --- | --- |
| argv.fast-path | commander help gains `post-tool-failure [options]` (PostToolUseFailure hook) and re-wraps every command description to the wider column; (a) on the hook steps |
| cell.calib-1 | (a); (b) `pnpm test -- --run` |
| cell.round-1-sofar | (a); (b) |
| cell.smoke-4-drive | (a); (b) |
| cell.smoke-4-sofar | (a); (b) |
| repo.branch-elsewhere | (a) |
| repo.drive-nudge | (a); (b) `npm test` |
| repo.hook-lifecycle | (a) |
| repo.peers | (a) |
| syn.baseline | (a) |
| syn.corrupt | (a); every fold warning byte-identical |
| syn.guards | (a); every guard line byte-identical |
| syn.lifecycle | (a) |
| syn.many | (a) |
| syn.no-git | (a) |
| syn.unicode | (a) |

Not exercised by any fixture: `post-tool-failure` itself (no step fails a
tool), `ok:false` / `exit` / `failed` / `last_test` on a failure, the
diagnostics store (outside `.sofar/`, never compared), `suggestion_*`
events, the fold-parity cases (their own goldens under `fold-parity/`).

## Re-record: planned vs found scope (scope-baseline 1.1–1.3)

The fold marks a task added after work began `found: true`; the status
gauge measures the plan, and a `Progress:` line gains a breakdown clause
only when the record has found work (docs/SPEC.md §Planned and found scope).
Every other byte is unchanged; both TypeScript and the Rust core
(`SOFAR_CORE=target/release/sofar-core`) pass the re-recorded set.

| golden | reason |
| --- | --- |
| fold-parity FP-01, FP-03, FP-18, FP-19 (state.json) | one task gains `"found": true` |
| render-parity FP-01, FP-03, FP-18, FP-19, repo.harness-build, repo.task-drop-state, synthetic.corrupt | `Progress:` gains ` (plan: <d>/<p> done; found: <o> open of <t>)`; byte counts move with it |
| syn.corrupt | the same clause on status, plan.md and the digests |
| syn.lifecycle | step 3 `finished 0/2 (1 dropped) done` → `finished 0/1 done`: a planned drop leaves the denominator |

## Add: a follow-up names its parent (scope-baseline 2.1, D2)

`task_added` takes an optional `parent`; the fold carries it and keeps it
across a plan replace, and plan.md indents a child under its parent
(docs/SPEC.md §Planned and found scope). A new fold-parity case covers a
grandchild, a cross-phase and an unknown parent, an invalid self-parent and a
restate. No existing golden moved; TypeScript, the Rust core
(`SOFAR_CORE=target/release/sofar-core`) and the black-box binary
(`SOFAR_CONFORMANCE_BIN`) pass it.

| golden | reason |
| --- | --- |
| fold-parity/cases/FP-27-found-and-parent.{json,jsonl} | new case |
| fold-parity/golden/FP-27-found-and-parent.state.json | new case |
| render-parity/golden/fold-parity.cases.FP-27-found-and-parent.txt | new case |

## Add: rulings need your call (scope-baseline 2.3, D4)

`ruling_requested` {question, task?} folds an open ruling into `rulings`
(present only when non-empty); a decision_logged naming it in `answers`
(`R<n>`) settles it, and the first answer stands (docs/SPEC.md §Rulings).
Open rulings render as `Needs your call (<K>):` in plan.md and status, and
as a fixed digest block. A new fold-parity case covers an answer, a late
second answer, an answer to a ruling never asked, an empty question and a
malformed handle. The fold-parity count assertion in
`crates/sofar-core/tests/fold_parity.rs` moves 26 → 28, which also catches
up FP-27. No existing golden moved; TypeScript, the Rust core and the
black-box binary pass it.

| golden | reason |
| --- | --- |
| fold-parity/cases/FP-28-rulings.{json,jsonl} | new case |
| fold-parity/golden/FP-28-rulings.state.json | new case |
| render-parity/golden/fold-parity.cases.FP-28-rulings.txt | new case |

## Move: a resolved stage offers the close (scope-baseline 3.1, D6)

When every planned task on an active record is done or dropped, the digest
gains a fixed `Planned scope resolved (<d>/<p>) — offer the operator to close
it: …` line before the next task, and the status line gains a ` · close?`
segment (docs/SPEC.md §Status-line gauge, "A resolved stage"). Every moved
golden is a finished-but-open record; nothing else in them moved. The
unfiltered `SOFAR_CONFORMANCE_BIN` candidate run fails the same 27 goldens
on 7d894c0 as after this change — it predates 3.1.

| golden | reason |
| --- | --- |
| render-parity: 38 `records.repo.*`, `synthetic.many.*` and FP-17 goldens | the digest line; `digest:*` byte counts move with it |
| conformance repo.session-start, repo.drive-reach, repo.branch-elsewhere, cell.round-1-sofar, cell.smoke-4-drive, syn.many, syn.lineage | the digest line in the SessionStart hook output |
| conformance repo.statusline, cell.* statusline steps | ` · close?` after the fraction |
