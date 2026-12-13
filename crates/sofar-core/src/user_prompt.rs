//! `event user-prompt`, `event stop` and `event session-end` (rust-core 2.5):
//! `handleUserPrompt`, `handleStop`, `handleSessionEnd` in `cli/event.ts`,
//! `docs/HOTPATH.md` §user-prompt, §stop, §session-end.

use std::path::Path;

use crate::append::{append_and_project, fold_state};
use crate::attribution::{AttributionQuery, CommitAttribution, read_attribution_query};
use crate::cli::Hook;
use crate::cross_conflicts::{CrossFileConflict, cross_conflicts_from_open_sessions};
use crate::date::now_ms;
use crate::envelope::iso_from_epoch_ms;
use crate::fold::{GuardViolation, InitiativeState, SessionState, session_debt};
use crate::fold_cli::CmdResult;
use crate::git::{GitState, read_git_state};
use crate::home::resolve_session_first;
use crate::hook::{clip_to, parse_hook, str_field};
use crate::host::{CLAUDE_CODE, hook_host, session_title, title_to_apply, with_session_title};
use crate::index_lexicon::refresh_lexicon;
use crate::index_tier0::{refresh_tier0, refresh_tier0_known};
use crate::json::{Json, Object};
use crate::layout::Layout;
use crate::lessons::{
    Lesson, LessonKind, LessonsSource, indexed_lessons, lessons_enabled, lessons_source,
    relevant_lessons,
};
use crate::peers::{Peer, resolve_peers};
use crate::post_tool::{GUARD_RULES_MAX, render_subject};
use crate::projections::{RunLiveness, retire_enabled, retired_ordinals, task_progress};
use crate::prompt_buffer::{
    PROMPT_ANNOUNCE_MIN, PromptAuthor, capture_prompt, prompt_author, prompt_keep_line,
};
use crate::session_pointer::{clear_session_pointer, write_session_pointer};
use crate::shipwatch::{note_engine, note_upstream};
use crate::status::{
    FileConflict, QUICK_LANE, focus_task, link_ask_enabled, open_session_file_conflicts,
    open_session_files,
};
use crate::text::{cmp_utf16, utf16_len, utf16_prefix};
use crate::told::{add_told, read_told, told_key};
use crate::version::engine_version;

pub const STOP_BLOCK_MESSAGE: &str = "Write back to the sofar record before finishing: call sofar_end_session (or append session_ended via `sofar event append`).";

/// `toolStopMessage` (felt-latency L4): the tool-mode hold naming the session
/// that owes, so a write-back filed under another id settles in one retry.
#[must_use]
pub fn tool_stop_message(session_id: &str) -> String {
    STOP_BLOCK_MESSAGE.replacen(
        "call sofar_end_session",
        &format!("call sofar_end_session with session_id {session_id}"),
        1,
    )
}

/// `codexStopMessage` (agents-parity 3.3): the hold as a Codex session reads
/// it, naming the session and record the write-back must land in.
#[must_use]
pub fn codex_stop_message(slug: &str, session_id: &str, inline: bool) -> String {
    let append = format!(
        "call sofar_end_session with session_id {session_id} (or `sofar event append {slug} --type session_ended --source codex --session {session_id}`)."
    );
    if inline {
        format!(
            "Write back to the sofar record before finishing: end your reply with a ```sofar block — {{\"summary\":\"…\",\"next_action\":\"…\"}} plus any tasks, decisions, memories, notes — or {append}"
        )
    } else {
        format!("Write back to the sofar record before finishing: {append}")
    }
}

/// The close line every Stop hold ends with (r4-fixes H3); `SOFAR_HOLD_CLOSE=off` drops it.
pub const HOLD_CLOSE_LINE: &str =
    "Then end on one line restating your answer: it is what the operator reads last.";

fn hold_close(mut lines: Vec<String>) -> String {
    if std::env::var_os("SOFAR_HOLD_CLOSE").is_none_or(|v| v != "off") {
        lines.push(HOLD_CLOSE_LINE.to_owned());
    }
    lines.join("\n")
}
pub const NUDGE_DRIFT_MIN: u64 = 5;
pub const PARALLEL_WRAP_BUDGET: usize = 420;
pub const FILE_CONFLICT_BUDGET: usize = 300;
pub const FILE_CONFLICT_MAX_PATHS: usize = 3;
pub const CROSS_CONFLICT_BUDGET: usize = 320;
pub const CROSS_CONFLICT_MAX_PATHS: usize = 3;
pub const PEER_LINE_BUDGET: usize = 300;
pub const PEER_MAX_NAMES: usize = 3;
pub const LESSON_LINE_BUDGET: usize = 320;
pub const ENGINE_LINE_BUDGET: usize = 320;
pub const LANDED_WINDOW: usize = 100;
pub const LANDED_BUDGET: usize = 300;
pub const LANDED_MAX_SHAS: usize = 3;
pub const PING_MAX_SLUGS: usize = 2;
pub const PING_BUDGET: usize = 340;
pub const GUARD_SUBJECTS_MAX: usize = 3;

fn ok(stdout: String) -> CmdResult {
    CmdResult {
        exit_code: 0,
        stdout,
        stderr: String::new(),
    }
}

fn silent() -> CmdResult {
    ok(String::new())
}

fn resolve_bound(layout: &Layout, session_id: &str) -> Option<String> {
    resolve_session_first(layout, Some(session_id)).map(|(slug, _)| slug)
}

/// `sessionGuardViolations`.
fn session_guard_violations<'a>(
    state: &'a InitiativeState,
    session_id: &str,
    since: Option<&str>,
) -> Vec<&'a GuardViolation> {
    state
        .guard_violations
        .iter()
        .filter(|v| v.session == session_id && since.is_none_or(|s| cmp_utf16(&v.ts, s).is_gt()))
        .collect()
}

/// `guardViolationLines`: ≤2 rules by ordinal, ≤3 subjects each.
#[must_use]
pub fn guard_violation_lines(
    violations: &[&GuardViolation],
    root: &Path,
    decisions: &[crate::fold::DecisionState],
) -> Vec<String> {
    if violations.is_empty() {
        return Vec::new();
    }
    let mut by_rule: Vec<(u64, Vec<&GuardViolation>)> = Vec::new();
    for v in violations {
        match by_rule.iter_mut().find(|(d, _)| *d == v.decision) {
            Some(slot) => slot.1.push(v),
            None => by_rule.push((v.decision, vec![v])),
        }
    }
    let mut ordinals: Vec<u64> = by_rule.iter().map(|(d, _)| *d).collect();
    ordinals.sort_unstable();
    let mut lines = Vec::new();
    for ordinal in ordinals.iter().take(GUARD_RULES_MAX) {
        let group = &by_rule
            .iter()
            .find(|(d, _)| d == ordinal)
            .expect("grouped")
            .1;
        let head = group[0];
        let named: Vec<String> = group
            .iter()
            .take(GUARD_SUBJECTS_MAX)
            .map(|v| render_subject(v.domain, &v.subject, root))
            .collect();
        let more = if group.len() > named.len() {
            format!(" (+{} more)", group.len() - named.len())
        } else {
            String::new()
        };
        #[allow(clippy::cast_possible_truncation, reason = "ordinals fit usize")]
        let handle = crate::projections::handle_at(decisions, *ordinal as usize);
        lines.push(format!(
            "sofar: [{handle}] guard crossed — \"{}\" — {} event(s): {}{more} (guard: {}).",
            head.rule,
            group.len(),
            named.join(", "),
            head.guard
        ));
    }
    if ordinals.len() > GUARD_RULES_MAX {
        lines.push(format!(
            "sofar: …and {} more guarded rule(s) crossed — `sofar doctor` lists them.",
            ordinals.len() - GUARD_RULES_MAX
        ));
    }
    lines
}

/// `/D(\d+)(?:·[0-9a-z]{4})?$/` on a lesson handle → `decisions/D<n>.md`.
fn shard_of(handle: &str) -> Option<String> {
    // The check suffix (r4-fixes U5) is not part of the shard's name.
    let handle = match handle.rsplit_once('·') {
        Some((head, suffix))
            if suffix.chars().count() == 4
                && suffix
                    .bytes()
                    .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase()) =>
        {
            head
        }
        _ => handle,
    };
    let digits = handle.len() - handle.trim_end_matches(|c: char| c.is_ascii_digit()).len();
    let head = &handle[..handle.len() - digits];
    (digits > 0 && head.ends_with('D')).then(|| format!("decisions/D{}.md", &handle[head.len()..]))
}

/// `lessonLines`: ruled out, decided or noted before, pointing at where the
/// full text is — this record's decision shard, or another's (D15).
fn lesson_lines(lessons: &[Lesson]) -> Vec<String> {
    lessons
        .iter()
        .map(|l| {
            let matched = format!("matched: {}", l.terms.join(", "));
            // The decision's own shard (memory-lead D45), when the handle ends in D<n>.
            let file = shard_of(&l.handle).unwrap_or_else(|| "decisions.md".to_owned());
            let place = l
                .initiative
                .as_ref()
                .map_or_else(|| file.clone(), |i| format!("{i}/{file}"));
            let line = match l.kind {
                LessonKind::Decided => format!(
                    "sofar: decided before — [{}] chose {} ({matched}; full text in {place})",
                    l.handle, l.text
                ),
                LessonKind::Noted => {
                    format!(
                        "sofar: noted before — [{}] {} ({matched})",
                        l.handle, l.text
                    )
                }
                LessonKind::Rejected | LessonKind::Failure => format!(
                    "sofar: ruled out before — [{}] {} ({matched}; full text in {place})",
                    l.handle, l.text
                ),
            };
            clip_to(&line, LESSON_LINE_BUDGET)
        })
        .collect()
}

/// The told-set subject a lesson is keyed under — a prompt, not a path (D15).
pub const LESSON_TOLD_SUBJECT: &str = "prompt";

/// `promptLessons`: ranked over the repo-wide lexicon tier and told once per
/// session, or — with `SOFAR_LESSONS=fold`, or when the tier cannot be read —
/// over this record's fold alone. The told set is written only for what
/// renders, and a failed write re-tells.
fn prompt_lessons(
    layout: &Layout,
    state: &InitiativeState,
    slug: &str,
    session_id: &str,
    prompt: &str,
) -> Vec<Lesson> {
    let retire = retire_enabled();
    if lessons_source() == LessonsSource::Index {
        let suffix = format!(" {LESSON_TOLD_SUBJECT}");
        let shown: std::collections::HashSet<String> = read_told(layout, session_id)
            .into_iter()
            .filter_map(|k| k.strip_suffix(&suffix).map(str::to_owned))
            .collect();
        // An unreadable or stale tier is the fold's to answer.
        let ranked = refresh_lexicon(layout)
            .and_then(|mut index| indexed_lessons(&mut index, state, slug, prompt, &shown, retire));
        if let Ok(lessons) = ranked {
            let keys: Vec<String> = lessons
                .iter()
                .filter_map(|l| l.key.as_deref().map(|k| told_key(k, LESSON_TOLD_SUBJECT)))
                .collect();
            add_told(layout, session_id, &keys);
            return lessons;
        }
    }
    relevant_lessons(state, prompt, retire)
}

/// `myFileConflicts`.
fn my_file_conflicts(state: &InitiativeState, session_id: &str) -> Vec<FileConflict> {
    open_session_file_conflicts(state, Some(session_id))
        .into_iter()
        .filter(|c| c.sessions.iter().any(|s| s == session_id))
        .collect()
}

/// `fileConflictLine`.
fn file_conflict_line(mine: &[FileConflict], session_id: &str) -> Option<String> {
    if mine.is_empty() {
        return None;
    }
    let named: Vec<String> = mine
        .iter()
        .take(FILE_CONFLICT_MAX_PATHS)
        .map(|c| {
            let others: Vec<&str> = c
                .sessions
                .iter()
                .map(String::as_str)
                .filter(|s| *s != session_id)
                .collect();
            format!("{} (session {})", c.path, others.join(", "))
        })
        .collect();
    let more = if mine.len() > named.len() {
        format!(" (+{} more)", mine.len() - named.len())
    } else {
        String::new()
    };
    Some(clip_to(
        &format!(
            "sofar: {} file(s) you touched are ALSO open in another live session — {}{more}.",
            mine.len(),
            named.join("; ")
        ),
        FILE_CONFLICT_BUDGET,
    ))
}

/// `myCrossConflicts`.
fn my_cross_conflicts(
    layout: &Layout,
    state: &InitiativeState,
    slug: &str,
    session_id: &str,
) -> Vec<CrossFileConflict> {
    let files: Vec<String> = open_session_files(state, Some(session_id))
        .into_iter()
        .filter(|(s, _)| *s == session_id)
        .map(|(_, f)| f.to_owned())
        .collect();
    if files.is_empty() {
        return Vec::new();
    }
    cross_conflicts_from_open_sessions(&refresh_tier0(layout), slug, session_id, &files)
}

/// `crossConflictLine`.
fn cross_conflict_line(cross: &[CrossFileConflict], slug: &str) -> Option<String> {
    if cross.is_empty() {
        return None;
    }
    let named: Vec<String> = cross
        .iter()
        .take(CROSS_CONFLICT_MAX_PATHS)
        .map(|c| {
            let others: Vec<String> = c
                .holders
                .iter()
                .filter(|h| h.initiative != slug)
                .map(|h| format!("{} on {}", h.session, h.initiative))
                .collect();
            format!("{} (session {})", c.path, others.join(", "))
        })
        .collect();
    let more = if cross.len() > named.len() {
        format!(" (+{} more)", cross.len() - named.len())
    } else {
        String::new()
    };
    Some(clip_to(
        &format!(
            "sofar: {} file(s) you touched are ALSO open in a live session on ANOTHER initiative — {}{more}.",
            cross.len(),
            named.join("; ")
        ),
        CROSS_CONFLICT_BUDGET,
    ))
}

/// `reachablePeerLine`.
fn reachable_peer_line(others: &[String]) -> Option<String> {
    if others.is_empty() {
        return None;
    }
    let resolved = resolve_peers(others);
    let found: Vec<&Peer> = others
        .iter()
        .filter_map(|id| resolved.iter().find(|p| p.session_id == *id))
        .collect();
    if found.is_empty() {
        return None;
    }
    let named: Vec<String> = found
        .iter()
        .take(PEER_MAX_NAMES)
        .map(|p| {
            if p.ambiguous {
                format!("\"{}\" (in {})", p.name, p.cwd)
            } else {
                format!("\"{}\"", p.name)
            }
        })
        .collect();
    let more = if found.len() > named.len() {
        format!(", +{} more", found.len() - named.len())
    } else {
        String::new()
    };
    let one = found.len() == 1;
    let head = if one {
        "sofar: that session is live in Claude Code as "
    } else {
        "sofar: those sessions are live in Claude Code as "
    };
    let tail = if one {
        " — message it if your change affects its work, then RECORD what it says; a message is not in the record."
    } else {
        " — message them if your change affects their work, then RECORD what they say; a message is not in the record."
    };
    Some(clip_to(
        &format!("{head}{}{more}{tail}", named.join(", ")),
        PEER_LINE_BUDGET,
    ))
}

/// `parallelWrapLine`.
/// `DRIVE_LINE_BUDGET` (drive-visibility 3.2).
pub const DRIVE_LINE_BUDGET: usize = 200;

/// `driveLine`: how the session's initiative's run stands, for a run still
/// open or stopped since this session began, and ONLY when it moved since
/// this session last saw it (the line minus its liveness word). The lock is
/// probed only once the line will print; a driven session gets no line.
fn drive_line(root: &Path, state: &InitiativeState, me: &SessionState) -> Option<String> {
    if std::env::var_os(crate::nudge::NUDGE_ENV).is_some_and(|v| !v.is_empty()) {
        return None;
    }
    let run = state.runs.last()?;
    if run
        .stopped
        .as_deref()
        .is_some_and(|stopped| cmp_utf16(stopped, &me.started).is_lt())
    {
        return None;
    }
    let n = run.handoffs.len();
    let p = task_progress(&state.phases);
    // On a lanes run, what its lanes hold (drive-lanes D22).
    let now = if run.stopped.is_none() {
        crate::drive_queue::task_in_flight(state)
    } else {
        None
    };
    let mut parts = vec![format!("{n} handoff{}", if n == 1 { "" } else { "s" })];
    if let Some(now) = now {
        parts.push(format!("now on {now}"));
    }
    parts.push(format!("{}/{}", p.done, p.total));
    let tail = parts.join(" · ");
    let stopped = run.stopped.as_ref().map(|_| {
        format!(
            "stopped: {}",
            run.stop_reason.as_deref().unwrap_or("unknown")
        )
    });
    if !crate::drive_seen::note_drive_seen(
        root,
        &me.id,
        &format!(
            "{} {} · {tail}",
            run.id,
            stopped.as_deref().unwrap_or("open")
        ),
    ) {
        return None;
    }
    let fate = stopped.unwrap_or_else(|| {
        match crate::run_lock::probe_run_lock(root, &run.id) {
            RunLiveness::Held => "running",
            RunLiveness::Free => "driver gone",
            RunLiveness::Absent => "liveness unknown",
        }
        .to_owned()
    });
    Some(clip_to(
        &format!("sofar drive: run {} {fate} · {tail}", run.id),
        DRIVE_LINE_BUDGET,
    ))
}

/// `launchedDriveLine` (drive-reach 1.3): the drive line plus `on <slug>` for
/// a run this session launched on another initiative or worktree, read from
/// its progress file; gated on the drive-seen mark `<session id>/launched`.
fn launched_drive_line(root: &Path, slug: &str, me: &SessionState) -> Option<String> {
    if std::env::var_os(crate::nudge::NUDGE_ENV).is_some_and(|v| !v.is_empty()) {
        return None;
    }
    let worktree = crate::diagnostics::clone_real_path(root)
        .to_string_lossy()
        .into_owned();
    let p = crate::run_progress::launched_run(root, &me.id, Some((slug, &worktree)))?;
    let n = p.handoffs;
    let mut parts = vec![format!("{n} handoff{}", if n == 1 { "" } else { "s" })];
    if let Some(task) = p.task.as_ref().filter(|_| !p.stopped) {
        parts.push(format!("now on {task}"));
    }
    parts.push(format!("{}/{}", p.done, p.total));
    let tail = parts.join(" · ");
    let stopped = p
        .stopped
        .then(|| format!("stopped: {}", p.stop_reason.as_deref().unwrap_or("unknown")));
    if !crate::drive_seen::note_drive_seen(
        root,
        &format!("{}/launched", me.id),
        &format!(
            "{} {} · {tail}",
            p.run,
            stopped.as_deref().unwrap_or("open")
        ),
    ) {
        return None;
    }
    let fate = stopped.unwrap_or_else(|| {
        match crate::run_lock::probe_run_lock(root, &p.run) {
            RunLiveness::Held => "running",
            RunLiveness::Free => "driver gone",
            RunLiveness::Absent => "liveness unknown",
        }
        .to_owned()
    });
    Some(clip_to(
        &format!("sofar drive: run {} on {} {fate} · {tail}", p.run, p.slug),
        DRIVE_LINE_BUDGET,
    ))
}

fn parallel_wrap_line(state: &InitiativeState, session_id: &str) -> Option<String> {
    let me = state.sessions.iter().find(|s| s.id == session_id)?;
    let since = me.ended.as_deref().unwrap_or(&me.started);
    let mut others: Vec<&SessionState> = state
        .sessions
        .iter()
        .filter(|s| {
            s.id != session_id
                && s.summary.is_some()
                && s.ended
                    .as_deref()
                    .is_some_and(|e| cmp_utf16(e, since).is_ge())
        })
        .collect();
    others.sort_by(|a, b| {
        cmp_utf16(
            b.ended.as_deref().unwrap_or(""),
            a.ended.as_deref().unwrap_or(""),
        )
    });
    let newest = others.first()?;
    let more = if others.len() > 1 {
        format!(" (+{} more)", others.len() - 1)
    } else {
        String::new()
    };
    let next = newest
        .next_action
        .as_ref()
        .map(|n| format!(" — next: {n}"))
        .unwrap_or_default();
    let head = format!(
        "sofar: session {} wrapped while you worked{more} — ",
        newest.id
    );
    let tail = format!("{next}.");
    // Reserve room for the actionable tail, then give the summary the rest.
    let reserved = utf16_len(&head) + utf16_len(&tail) + 2;
    let summary = if reserved < PARALLEL_WRAP_BUDGET {
        clip_to(
            newest.summary.as_deref().unwrap_or(""),
            PARALLEL_WRAP_BUDGET - reserved,
        )
    } else {
        String::new()
    };
    let body = if summary.is_empty() {
        String::new()
    } else {
        format!("\"{summary}\"")
    };
    Some(clip_to(
        &format!("{head}{body}{tail}"),
        PARALLEL_WRAP_BUDGET,
    ))
}

/// `engineChangedLine`.
fn engine_changed_line(was: Option<&str>) -> Option<String> {
    let was = was?;
    Some(clip_to(
        &format!(
            "sofar: the sofar engine changed under this session ({was} → {}). Your MCP tools are still the ones this session STARTED with, so anything added since is absent and an older tool silently does the older thing — restart the session to pick them up.",
            engine_version()
        ),
        ENGINE_LINE_BUDGET,
    ))
}

/// The push-state fragment and its epoch (r4-fixes A4): branch, whether HEAD
/// is the origin tip, and that tip. HEAD itself is out (quieter-layer 2.4): a
/// commit of this session's own re-told a line saying what it had just done.
pub const PUSH_FRAGMENT: &str = "push";
/// The debt nudge's fragment (r4-fixes A4).
pub const DEBT_FRAGMENT: &str = "debt";

#[must_use]
pub fn push_epoch(git: &GitState) -> String {
    format!(
        "{}:{}{}",
        git.branch,
        if git.synced { "=" } else { ">" },
        git.upstream.as_deref().unwrap_or("-")
    )
}

/// The push line and whether the debt nudge renders (r4-fixes A4): each told
/// once per epoch — push state, debt band — or every prompt under
/// `SOFAR_TOLD_LINES=off`.
fn told_state_lines(
    layout: &Layout,
    session_id: &str,
    told: Option<&[String]>,
    mut moved: Vec<(&'static str, Option<String>)>,
    git: Option<&GitState>,
    debt: u64,
) -> (Option<String>, bool) {
    let told_lines = told.is_some();
    let told = told.unwrap_or_default();
    let mut push = None;
    if let (Some(line), Some(g)) = (git_state_line(git), git) {
        if told_lines {
            let epoch = push_epoch(g);
            if crate::told::fragment_epoch(&told, PUSH_FRAGMENT).as_deref() != Some(epoch.as_str())
            {
                push = Some(line);
                moved.push((PUSH_FRAGMENT, Some(epoch)));
            }
        } else {
            push = Some(line);
        }
    }
    // Below the floor the band is forgotten, so the next climb re-tells.
    let mut nudge = debt >= NUDGE_DRIFT_MIN;
    if told_lines {
        let told_band = crate::told::fragment_epoch(&told, DEBT_FRAGMENT);
        let band = nudge.then(|| crate::told::debt_band(debt).to_string());
        if band != told_band {
            moved.push((DEBT_FRAGMENT, band.clone()));
        }
        nudge = band.is_some() && band != told_band;
        let fragments: Vec<(&str, Option<&str>)> =
            moved.iter().map(|(n, e)| (*n, e.as_deref())).collect();
        crate::told::update_told(layout, session_id, &[], &fragments);
    }
    (push, nudge)
}

/// `gitStateLine`.
fn git_state_line(git: Option<&GitState>) -> Option<String> {
    let git = git?;
    Some(match &git.upstream {
        None => format!("sofar: {} @ {}, never pushed.", git.branch, git.head),
        Some(_) if git.synced => format!(
            "sofar: {} @ {}, pushed (in sync with origin/{}).",
            git.branch, git.head, git.branch
        ),
        Some(upstream) => format!(
            "sofar: {} @ {}, NOT pushed (origin/{} at {upstream}).",
            git.branch, git.head, git.branch
        ),
    })
}

/// `minesLanded`.
fn mines_landed(mine: &[&CommitAttribution], walked: usize, branch: &str) -> String {
    let named: Vec<String> = mine
        .iter()
        .take(LANDED_MAX_SHAS)
        .map(|c| utf16_prefix(&c.sha, 7))
        .collect();
    let more = if mine.len() > named.len() {
        format!(", +{} more", mine.len() - named.len())
    } else {
        String::new()
    };
    let count = if walked >= LANDED_WINDOW {
        format!("at least {}", mine.len())
    } else {
        mine.len().to_string()
    };
    clip_to(
        &format!(
            "sofar: {count} commit(s) of this record just landed on origin/{branch} ({}{more}) — that work has SHIPPED; if a next action was waiting on the push, it is done.",
            named.join(", ")
        ),
        LANDED_BUDGET,
    )
}

/// `othersLanded` (push-ping-reach D1).
fn others_landed(
    layout: &Layout,
    slug: &str,
    session_id: &str,
    arrived: &[CommitAttribution],
) -> Option<String> {
    let mut slugs: Vec<&str> = Vec::new();
    for c in arrived {
        for s in &c.initiatives {
            if s != slug && !slugs.contains(&s.as_str()) {
                slugs.push(s);
            }
        }
    }
    slugs.sort_by(|a, b| cmp_utf16(a, b));
    if slugs.is_empty() {
        return None;
    }
    let known: Vec<_> = refresh_tier0_known(layout)
        .into_iter()
        .filter(|row| slugs.contains(&row.initiative.as_str()) && row.session != session_id)
        .collect();
    if known.is_empty() {
        return None;
    }
    let mut ids: Vec<String> = Vec::new();
    for row in &known {
        if !ids.contains(&row.session) {
            ids.push(row.session.clone());
        }
    }
    let peers = resolve_peers(&ids);
    let reachable: Vec<(&crate::index_tier0::Tier0Known, &Peer)> = known
        .iter()
        .filter_map(|row| {
            peers
                .iter()
                .find(|p| p.session_id == row.session)
                .map(|p| (row, p))
        })
        .collect();
    if reachable.is_empty() {
        return None;
    }
    let named: Vec<String> = reachable
        .iter()
        .take(PING_MAX_SLUGS)
        .map(|(row, peer)| format!("{} (live as \"{}\")", row.initiative, peer.name))
        .collect();
    let more = if reachable.len() > named.len() {
        format!(", +{} more", reachable.len() - named.len())
    } else {
        String::new()
    };
    Some(clip_to(
        &format!(
            "sofar: this push also carried commits of {}{more} — those sessions do not know yet unless they prompt. Tell them if it unblocks them, then RECORD what they say; a message is not the record.",
            named.join(", ")
        ),
        PING_BUDGET,
    ))
}

/// `landedNotice` (commit-attribution 3.4, D11): mark first, walk only on movement.
fn landed_notice(
    layout: &Layout,
    slug: &str,
    session_id: &str,
    git: Option<&GitState>,
) -> Vec<String> {
    let Some(git) = git else { return Vec::new() };
    let (previous, moved) = note_upstream(
        layout,
        session_id,
        &git.branch,
        git.upstream_full.as_deref(),
    );
    let Some(upstream) = &git.upstream_full else {
        return Vec::new();
    };
    if !moved {
        return Vec::new();
    }
    let query = AttributionQuery {
        range: Some(match &previous {
            None => upstream.clone(),
            Some(prev) => format!("{prev}..{upstream}"),
        }),
        max_count: Some(LANDED_WINDOW),
        first_push_of: previous.is_none().then(|| git.branch.clone()),
    };
    let Some(arrived) = read_attribution_query(&layout.root, &query) else {
        return Vec::new();
    };
    let mut lines = Vec::new();
    let mine: Vec<&CommitAttribution> = arrived
        .iter()
        .filter(|c| c.initiatives.iter().any(|s| s == slug))
        .collect();
    if !mine.is_empty() {
        lines.push(mines_landed(&mine, arrived.len(), &git.branch));
    }
    if let Some(theirs) = others_landed(layout, slug, session_id, &arrived) {
        lines.push(theirs);
    }
    lines
}

/// The prompt, kept privately by id so the brief can grow by reference
/// (r3-fixes 2.9, D6). The id is offered only for a prompt long enough to be
/// worth not retyping, and never in the quick lane, which has no brief.
fn keep_line(root: &Path, slug: &str, session_id: &str, prompt: &str) -> Option<String> {
    if slug == QUICK_LANE {
        return None;
    }
    #[allow(clippy::cast_possible_truncation, reason = "epoch ms fit i64")]
    let ts = iso_from_epoch_ms(now_ms() as i64);
    let id = capture_prompt(root, session_id, prompt, &ts)?;
    (utf16_len(prompt) >= PROMPT_ANNOUNCE_MIN).then(|| prompt_keep_line(&id))
}

/// The carriers' answer for this prompt (r4-fixes B14, D25, and the intent
/// carrier that supersedes D25's first-prompt-only rule): the record the
/// session serves from here on, and the line that says so when it moved.
fn carried_home(
    layout: &Layout,
    from: String,
    session_id: &str,
    prompt: Option<&str>,
    hook: &crate::json::Object,
) -> (String, Option<String>) {
    let carried = prompt.and_then(|p| {
        crate::carrier::carry_first_prompt(layout, &from, session_id, p, hook_host(hook).tool)
    });
    if let Some(to) = carried {
        let line = crate::carrier::carrier_line(&from, &to, session_id);
        return (to, Some(line));
    }
    // Else the operator's stated intent, at any prompt (the intent carrier).
    let intended = prompt.and_then(|p| {
        crate::carrier::carry_intent(layout, &from, session_id, p, hook_host(hook).tool)
    });
    match intended {
        Some(to) => {
            let line = crate::carrier::intent_line(&from, &to, session_id);
            (to, Some(line))
        }
        None => (from, None),
    }
}

/// `handleUserPrompt`.
#[must_use]
#[allow(
    clippy::too_many_lines,
    reason = "one hook, its notices in the TypeScript order"
)]
pub fn handle_user_prompt(root: &Path, input: &str) -> CmdResult {
    let layout = Layout::new(root);
    let hook = parse_hook(input);
    let Some(session_id) = str_field(&hook, "session_id") else {
        return silent();
    };
    let _ = write_session_pointer(&layout, session_id, "hook"); // D29
    let Some(from) = resolve_bound(&layout, session_id) else {
        return silent();
    };
    let text = str_field(&hook, "prompt");
    // Only the operator's words move the session, join the brief or page
    // clauses in; a peer's message may still draw recall (felt-latency L9).
    let author = text.map_or(PromptAuthor::Operator, prompt_author);
    let prompt = text.filter(|_| author == PromptAuthor::Operator);
    let cue = text.filter(|_| author != PromptAuthor::Machine);
    // The first-prompt carrier (B14, D25), before anything is read for the record.
    let (slug, carried_line) = carried_home(&layout, from, session_id, prompt, &hook);
    let state = fold_state(&layout, &slug);
    // The session's name follows the record's focus task (session-naming D1)
    // — decided before the registration check, because a session's first
    // prompt usually lands before its first event registers it.
    let title = prompt_title(&hook, &slug, &state, session_id, &layout);
    // Before the registration check: a bench session's only prompt lands
    // before anything registers it.
    let keep_captured = prompt.and_then(|p| keep_line(root, &slug, session_id, p));
    let (recall, map) = first_prompt_blocks(root, &layout, &hook, &state, session_id, cue);
    let glance = prompt_glance(
        &layout,
        &hook,
        &slug,
        session_id,
        prompt,
        carried_line.is_some(),
    );
    // The protocol's situational clauses (felt-latency L3), before the
    // registration check: a first prompt is the likeliest to call for one.
    let paged = prompt
        .filter(|_| hook_host(&hook).tool == CLAUDE_CODE)
        .and_then(|p| {
            let others: Vec<String> = crate::layout::initiative_slugs(&layout)
                .into_iter()
                .filter(|s| *s != slug)
                .collect();
            crate::paged::paged_clause_line(root, &layout, session_id, p, &others)
        });
    // The P<n> offer leans on PLAN; with PLAN paged out it waits for PLAN.
    let keep = keep_captured.filter(|_| {
        hook_host(&hook).tool != CLAUDE_CODE
            || crate::paged::keep_offer_allowed(root, &layout, session_id)
    });
    let Some(me) = state.sessions.iter().find(|s| s.id == session_id) else {
        let first: Vec<String> = [carried_line, glance, recall, map, keep, paged]
            .into_iter()
            .flatten()
            .collect();
        let result = if first.is_empty() {
            silent()
        } else {
            ok(first.join("\n"))
        };
        return with_session_title(Hook::UserPrompt, result, title.as_deref());
    };
    // The told set, read once for every told-once line this prompt renders.
    let told =
        crate::told::told_lines_enabled().then(|| crate::told::read_told(&layout, session_id));
    let mut moved: Vec<(&'static str, Option<String>)> = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    let mine = my_file_conflicts(&state, session_id);
    if let Some(line) = file_conflict_line(&mine, session_id) {
        lines.push(line);
    }
    let cross = my_cross_conflicts(&layout, &state, &slug, session_id);
    if let Some(line) = cross_conflict_line(&cross, &slug) {
        lines.push(line);
    }
    let mut siblings: Vec<String> = Vec::new();
    for id in mine.iter().flat_map(|c| c.sessions.iter().cloned()).chain(
        cross
            .iter()
            .flat_map(|c| c.holders.iter().map(|h| h.session.clone())),
    ) {
        if id != session_id && !siblings.contains(&id) {
            siblings.push(id);
        }
    }
    if let Some(line) = reachable_peer_line(&siblings) {
        lines.push(line);
    }
    let crossed = session_guard_violations(&state, session_id, me.ended.as_deref());
    let guards = guard_violation_lines(&crossed, root, &state.decisions);
    let wrap = parallel_wrap_line(&state, session_id);
    // Standing state, told when it changes (quieter-layer 2.4).
    let standing: Vec<String> = guards
        .iter()
        .chain(&lines)
        .chain(wrap.iter())
        .cloned()
        .collect();
    let (fresh, epoch) = crate::told::unrepeated(told.as_deref(), &standing);
    if let Some(told) = &told
        && epoch != crate::told::fragment_epoch(told, crate::told::REPEAT_FRAGMENT)
    {
        moved.push((crate::told::REPEAT_FRAGMENT, epoch));
    }
    let mut head: Vec<String> = guards.into_iter().filter(|l| fresh.contains(l)).collect();
    if let Some(cue) = cue
        && lessons_enabled()
    {
        head.extend(lesson_lines(&prompt_lessons(
            &layout, &state, &slug, session_id, cue,
        )));
    }
    head.extend(lines.into_iter().filter(|l| fresh.contains(l)));
    let mut lines = head;
    if let Some(wrap) = wrap.filter(|l| fresh.contains(l)) {
        lines.push(wrap);
    }
    // News too, of the run driving this initiative (drive-visibility 3.2).
    if let Some(drive) = drive_line(root, &state, me) {
        lines.push(drive);
    }
    // And of a run this session launched elsewhere (drive-reach 1.3).
    if let Some(launched) = launched_drive_line(root, &slug, me) {
        lines.push(launched);
    }
    // And what another record wrote about this one while the session ran
    // (r4-fixes B5), each mention told once.
    lines.extend(elsewhere_news(&layout, &hook, &slug, me, session_id));
    lines.extend(glance);
    let git = read_git_state(root);
    if let Some(line) =
        engine_changed_line(note_engine(&layout, session_id, engine_version()).as_deref())
    {
        lines.push(line);
    }
    lines.extend(landed_notice(&layout, &slug, session_id, git.as_ref()));
    // Nor under the quiet Stop (invisible-layer D1), which files the write-back itself.
    let debt = if slug == QUICK_LANE || crate::inline::stop_quiet() {
        0
    } else {
        session_debt(&state, me)
    };
    let (push, nudge) = told_state_lines(
        &layout,
        session_id,
        told.as_deref(),
        moved,
        git.as_ref(),
        debt,
    );
    lines.extend(push);
    if nudge {
        lines.push(format!(
            "sofar: {debt} unwritten events in THIS session — if the current batch of work is complete, write back now with sofar_end_session (summary + next action) while context is warm; an unwritten session gets force-blocked at Stop."
        ));
    }
    // The context ceiling (context-ceiling 3.1): Claude Code only, never a
    // driven session (D5).
    if hook_host(&hook).tool == CLAUDE_CODE
        && std::env::var_os(crate::nudge::NUDGE_ENV).is_none_or(|v| v.is_empty())
    {
        lines.extend(prompt_ceiling_line(root, &layout, &hook, session_id, me));
    }
    lines.extend(recall);
    lines.extend(map);
    lines.extend(keep);
    lines.extend(paged);
    // What the last quiet Stop left for this prompt (invisible-layer 1.3).
    lines.splice(0..0, crate::told::take_asks(&layout, session_id));
    lines.splice(0..0, carried_line); // the carrier's line leads (B14)
    let result = if lines.is_empty() {
        silent()
    } else {
        ok(lines.join("\n"))
    };
    with_session_title(Hook::UserPrompt, result, title.as_deref())
}

/// `promptCeilingLine` (context-ceiling 3.1): the gauge from the transcript
/// tail, the window only one the statusline stated; the band told rides the
/// told set's `ctx` fragment, written only when it moves.
fn prompt_ceiling_line(
    root: &Path,
    layout: &Layout,
    hook: &Object,
    session_id: &str,
    me: &SessionState,
) -> Option<String> {
    use crate::context_ceiling as cc;
    let settings = cc::hook_settings(root);
    if settings.mode == cc::Mode::Off {
        return None;
    }
    let tokens = cc::transcript_context_tokens(str_field(hook, "transcript_path")?)?;
    let told = crate::told::fragment_epoch(&read_told(layout, session_id), cc::CTX_FRAGMENT);
    let (line, epoch) = cc::prompt_ceiling(
        tokens,
        &settings,
        cc::stated_window(root, session_id),
        told.as_deref(),
        me.summary.is_some(),
    );
    if epoch != told {
        crate::told::update_told(
            layout,
            session_id,
            &[],
            &[(cc::CTX_FRAGMENT, epoch.as_deref())],
        );
    }
    line
}

/// The glance (r4-fixes B5): a prompt naming another open record, when no
/// carrier moved the session, hears that record's latest write-back.
fn prompt_glance(
    layout: &Layout,
    hook: &Object,
    slug: &str,
    session_id: &str,
    prompt: Option<&str>,
    carried: bool,
) -> Option<String> {
    let p = prompt.filter(|_| {
        !carried && hook_host(hook).tool != "cursor" && crate::index_mentions::elsewhere_enabled()
    })?;
    crate::elsewhere::glance_line(
        layout,
        slug,
        session_id,
        p,
        |s| fold_state(layout, s),
        |s| crate::home::record_open(layout, s),
    )
}

/// The prompt line (r4-fixes B5): what other records wrote about this one
/// since the session registered, each mention told once; never in the lane.
fn elsewhere_news(
    layout: &Layout,
    hook: &Object,
    slug: &str,
    me: &SessionState,
    session_id: &str,
) -> Vec<String> {
    if slug == QUICK_LANE
        || hook_host(hook).tool == "cursor"
        || !crate::index_mentions::elsewhere_enabled()
    {
        return Vec::new();
    }
    let mentions = crate::index_mentions::read_elsewhere(layout, slug);
    crate::elsewhere::elsewhere_prompt_lines(layout, &mentions, me, session_id)
}

/// Recall (memory-lead 4.3, D25) and the work map (r4-fixes B1, D16), both
/// before the registration check and both told once; never on Cursor, whose
/// prompt hook cannot inject.
fn first_prompt_blocks(
    root: &Path,
    layout: &Layout,
    hook: &Object,
    state: &InitiativeState,
    session_id: &str,
    prompt: Option<&str>,
) -> (Option<String>, Option<String>) {
    let Some(p) = prompt.filter(|_| hook_host(hook).tool != "cursor") else {
        return (None, None);
    };
    let recall = crate::recall::recall_enabled()
        .then(|| crate::recall::prompt_recall(layout, state, session_id, p))
        .flatten();
    let map = crate::workmap::workmap_enabled()
        .then(|| crate::workmap::prompt_workmap(root, layout, state, session_id, p))
        .flatten();
    (recall, map)
}

/// The session's name for this prompt (session-naming D1): Claude Code only.
fn prompt_title(
    hook: &crate::json::Object,
    slug: &str,
    state: &InitiativeState,
    session_id: &str,
    layout: &Layout,
) -> Option<String> {
    if hook_host(hook).tool != CLAUDE_CODE {
        return None;
    }
    title_to_apply(
        hook,
        &session_title(
            slug,
            focus_task(state).map(|(t, _)| t.id.as_str()),
            Some(session_id),
        ),
        layout,
    )
}

/// The quiet Stop (`quietStop`, invisible-layer 1.1, 1.3; D1): the core
/// answers silent at once. True when the session owes a write-back: the
/// TypeScript engine derives and files it, and leaves its own asks, after the
/// core has answered (`inline::hand_off`). Else the asks a strict Stop would
/// hold for — the test gate's, the merge and link asks — wait for the next
/// prompt's context (`told::defer_asks`).
#[must_use]
pub fn quiet_stop(root: &Path, input: &str) -> bool {
    let layout = Layout::new(root);
    let hook = parse_hook(input);
    let Some(session_id) = str_field(&hook, "session_id") else {
        return false;
    };
    let Some(slug) = resolve_bound(&layout, session_id) else {
        return false;
    };
    if slug == QUICK_LANE {
        return false;
    }
    let state = fold_state(&layout, &slug);
    let Some(session) = state.sessions.iter().find(|s| s.id == session_id) else {
        return false;
    };
    if session.summary.is_none() && session_debt(&state, session) != 0 {
        return true;
    }
    let mut asks: Vec<String> = Vec::new();
    if crate::checks::enforce_enabled() {
        let outcomes_known = crate::post_tool::post_tool_proves_success(hook_host(&hook).tool);
        let gate = stop_gate_for(root, &layout, &slug, &state, session, outcomes_known);
        if gate.blocks {
            asks.extend(gate.lines);
        }
    }
    if crate::merge::merge_block_enabled() {
        asks.extend(stop_merge_lines(root, &state, session));
    }
    if link_ask_enabled() {
        let retired = if retire_enabled() {
            retired_ordinals(&state)
        } else {
            Vec::new()
        };
        asks.extend(stop_link_lines(&state, session_id, &retired));
    }
    crate::told::defer_asks(&layout, session_id, &asks);
    false
}

/// `handleStop`: exit 2 with the block on stderr when this session owes a
/// write-back, or when the test gate (r3-fixes 2.10, D10/D11; memory-lead
/// D37) holds it — a rule bearing on its edits needs a covering test that
/// passed after the last one. `SOFAR_ENFORCE=off` restores D10's Stop.
#[must_use]
#[allow(clippy::too_many_lines, reason = "handleStop, ported step for step")]
pub fn handle_stop(root: &Path, input: &str) -> CmdResult {
    let layout = Layout::new(root);
    let hook = parse_hook(input);
    if hook.get("stop_hook_active") == Some(&Json::Bool(true)) {
        return silent();
    }
    let Some(session_id) = str_field(&hook, "session_id") else {
        return silent();
    };
    let Some(slug) = resolve_bound(&layout, session_id) else {
        return silent();
    };
    if slug == QUICK_LANE {
        return silent();
    }
    let state = fold_state(&layout, &slug);
    let Some(session) = state.sessions.iter().find(|s| s.id == session_id) else {
        return silent();
    };
    // A host whose PostToolUse proves nothing cannot show a pass: the gate's
    // asks there are unverifiable and never hold (r4-fixes U1b).
    let outcomes_known = crate::post_tool::post_tool_proves_success(hook_host(&hook).tool);
    let gate = crate::checks::enforce_enabled().then(|| {
        hold_once(
            &layout,
            &session.id,
            stop_gate_for(root, &layout, &slug, &state, session, outcomes_known),
        )
    });
    // The link ask (r3-fixes 2.5, D15) holds a session on its own too, once
    // per stop; SOFAR_LINK_ASK=off is its ablation arm.
    let asks = if link_ask_enabled() {
        let retired = if retire_enabled() {
            retired_ordinals(&state)
        } else {
            Vec::new()
        };
        stop_link_lines(&state, session_id, &retired)
    } else {
        Vec::new()
    };
    // The merge ask (r3-fixes D19); SOFAR_MERGE_BLOCK=off is its ablation arm.
    let merge = if crate::merge::merge_block_enabled() {
        stop_merge_lines(root, &state, session)
    } else {
        Vec::new()
    };
    // Drift gate (drift-signal 1.2): this session owes nothing when it wrote
    // back or never mutated the record.
    let owes = session.summary.is_none() && session_debt(&state, session) != 0;
    if !owes {
        let gate = gate.unwrap_or_default();
        if !gate.blocks && merge.is_empty() && asks.is_empty() {
            // A line the gate does not hold for (an unverifiable ask, U1b)
            // holds nothing on its own: it reaches the operator.
            if gate.lines.is_empty() {
                return silent();
            }
            let mut o = crate::json::Object::new();
            o.insert("systemMessage", Json::Str(gate.lines.join("\n")));
            return CmdResult {
                exit_code: 0,
                stdout: crate::json::stringify(&Json::Obj(o)),
                stderr: String::new(),
            };
        }
        let mut held = gate.lines;
        held.extend(merge);
        held.extend(asks);
        return CmdResult {
            exit_code: 2,
            stdout: String::new(),
            stderr: hold_close(held),
        };
    }
    // The in-band write-back (r4-fixes A1) asks for the block first; SOFAR_WRITEBACK=tool is 0.34's
    // line, and Claude Code's by default (r4-fixes H5).
    let tool = crate::host::hook_host(&hook).tool;
    let inline = crate::inline::writeback_inline_for(tool);
    let ask = if tool == crate::host::CODEX {
        codex_stop_message(&slug, session_id, inline)
    } else if inline {
        crate::inline::STOP_BLOCK_MESSAGE_INLINE.to_owned()
    } else {
        tool_stop_message(session_id)
    };
    let mut lines = vec![ask];
    lines.extend(guard_violation_lines(
        &session_guard_violations(&state, session_id, session.ended.as_deref()),
        root,
        &state.decisions,
    ));
    // Decision checks ride the same block (D9/D10): they run only here, where
    // the write-back gate already holds the session. Under the test gate, only
    // checks it cannot judge — not test-shaped — run here; its lines cover the rest.
    let files = session
        .activity
        .as_ref()
        .map(|a| a.files.clone())
        .unwrap_or_default();
    let gated = gate.is_some();
    if let Some(g) = gate {
        lines.extend(g.lines);
    }
    lines.extend(crate::checks::stop_check_lines(
        root,
        &crate::index_tier1::refresh_guards(&layout),
        &files,
        gated,
    ));
    lines.extend(merge);
    lines.extend(asks);
    CmdResult {
        exit_code: 2,
        stdout: String::new(),
        stderr: hold_close(lines),
    }
}

/// `stopMergeLines` (r3-fixes D19): a session that did work and began after
/// the newest merge since the record began, while no test has passed after an
/// edit since it. The suite is the session's own newest test command, else
/// the record's, as for the test gate (D10).
fn stop_merge_lines(root: &Path, state: &InitiativeState, session: &SessionState) -> Vec<String> {
    use crate::merge::{merge_facts, merge_stop_line, merge_view, reflog_merges, started_after};
    let Some(activity) = session.activity.as_ref() else {
        return Vec::new();
    };
    if activity.files.is_empty() && activity.commands == 0 {
        return Vec::new();
    }
    let merges = reflog_merges(root);
    if merges.is_empty() {
        return Vec::new();
    }
    let facts = merge_facts(&state.sessions);
    let view = merge_view(&merges, &facts);
    let Some(newest) = view.newest.as_ref() else {
        return Vec::new();
    };
    if view.verified || !started_after(&session.started, newest) {
        return Vec::new();
    }
    let own = activity
        .last_test
        .as_ref()
        .map(|t| crate::checks::suite_of(&t.cmd))
        .unwrap_or_default();
    let suite = if own.is_empty() {
        facts.suite
    } else {
        Some(own)
    };
    suite.map_or_else(Vec::new, |s| vec![merge_stop_line(newest, &s)])
}

/// At most this many links are asked at one Stop; the rest wait in the digest.
const STOP_LINKS_MAX: usize = 5;

/// `stopLinkLines` (r3-fixes 2.5, D15): one line per decision THIS session
/// filed with its link still pending, newest first, while it is in force — a
/// rule naming nothing, or a held link (2.6, D18).
fn stop_link_lines(state: &InitiativeState, session_id: &str, retired: &[usize]) -> Vec<String> {
    let live = |n: usize| {
        state
            .decisions
            .get(n.wrapping_sub(1))
            .is_some_and(|d| d.superseded_by.is_none())
            && !retired.contains(&n)
    };
    let mut lines: Vec<String> = Vec::new();
    let mut more = 0usize;
    for (i, d) in state.decisions.iter().enumerate().rev() {
        let Some(link) = &d.link_pending else {
            continue;
        };
        if link.session != session_id || !live(i + 1) {
            continue;
        }
        if lines.len() == STOP_LINKS_MAX {
            more += 1;
            continue;
        }
        // Every handle check-suffixed (r4-fixes U5).
        let handle = |n: usize| crate::projections::handle_at(&state.decisions, n);
        if let Some(h) = link.held {
            // A held link (r3-fixes 2.6, D18): why, and the answers.
            let n = handle(i + 1);
            let (why, answers) = crate::status::held_ask(state, i + 1, link, &live);
            #[allow(clippy::cast_possible_truncation, reason = "ordinals fit usize")]
            let h = handle(h as usize);
            lines.push(format!(
                "sofar: {n}, filed this session, names {h} as what it replaces, but {why}: the link is held and {h} stays in force. Answer before stopping: {}.",
                answers.join(", ")
            ));
            continue;
        }
        #[allow(clippy::cast_possible_truncation, reason = "ordinals fit usize")]
        let may: Vec<usize> = link
            .candidates
            .iter()
            .map(|&n| n as usize)
            .filter(|&n| live(n))
            .collect();
        let target = may
            .first()
            .map_or_else(|| "D<n>".to_owned(), |&n| handle(n));
        let what = if may.is_empty() {
            String::new()
        } else {
            let named: Vec<String> = may.iter().map(|&n| handle(n)).collect();
            format!(" — it may replace {}", named.join(" or "))
        };
        let n = handle(i + 1);
        lines.push(format!(
            "sofar: {n} is a rule this session filed naming nothing it replaces{what}. Answer before stopping: `sofar supersedes {n} {target}` if it does, `sofar supersedes {n} none` if not."
        ));
    }
    if more > 0 {
        lines.push(format!(
            "sofar: …and {more} more pending link(s) this session filed (the digest lists them)."
        ));
    }
    lines
}

/// `gitChangesFor` (r3-fixes D23, D26): cached against the mark count and
/// the pathspecs; empty for an unmarked session; a git failure is never cached.
fn git_changes_for(
    root: &Path,
    layout: &Layout,
    session: &str,
    index: &crate::index_tier1::GuardIndex,
) -> Vec<String> {
    let Some(marks) = crate::wrote::read_wrote(layout, session) else {
        return Vec::new();
    };
    let specs = crate::checks::gate_pathspecs(index);
    let key = crate::wrote::pathspec_key(specs.as_deref());
    if let Some(cached) = crate::wrote::cached_changes(layout, session, marks, &key) {
        return cached;
    }
    let Some(files) = crate::checks::worktree_changes(root, specs.as_deref()) else {
        return Vec::new();
    };
    crate::wrote::cache_changes(layout, session, marks, &key, &files);
    files
}

/// `gateIndex` (r3-fixes 2.13, D23): the declared index as the session's last
/// hook refreshed it, no freshness pass, with the bound record's own entries
/// rebuilt from the fold Stop already holds. A missing or old index is built.
fn gate_index(
    layout: &Layout,
    slug: &str,
    state: &InitiativeState,
) -> crate::index_tier1::GuardIndex {
    let mut index = crate::index_tier1::read_guards(layout)
        .unwrap_or_else(|| crate::index_tier1::refresh_guards(layout));
    index.scoped.retain(|d| d.initiative != slug);
    index
        .scoped
        .extend(crate::index_tier1::scoped_from_fold(slug, &state.decisions));
    index
}

/// Whether a dirty file git names is another session's edit, not this one's:
/// written before this session began (r4-fixes H1), outside every one of its
/// may-write windows (H13), captured by another session's hook as it was
/// written (H20), or held by a peer's window narrower than any of this
/// session's that holds it (felt-latency L8): a peer's shell write during a
/// longer command of ours. The file index and the peers' windows load only
/// when the checks before them pass.
#[allow(
    clippy::too_many_arguments,
    reason = "stopGateFor's inline test, step for step"
)]
fn anothers_dirt(
    mtime: f64,
    started: Option<f64>,
    windows: Option<&[crate::wrote::WriteWindow]>,
    peers: &mut Option<crate::index_tier1::FileIndex>,
    peer_ws: &mut Option<Vec<Vec<crate::wrote::WriteWindow>>>,
    layout: &Layout,
    path: &str,
    session: &str,
) -> bool {
    started.is_some_and(|at| mtime < at)
        || windows.is_some_and(|w| !crate::wrote::in_window(mtime, w, DIRT_SLACK_MS))
        || crate::index_tier1::captured_by_peer(
            peers.get_or_insert_with(|| crate::index_tier1::refresh_files(layout)),
            path,
            session,
            mtime,
            DIRT_SLACK_MS,
            DIRT_SLACK_MS,
        )
        || windows.is_some_and(|w| {
            crate::wrote::peer_wrote_it(
                mtime,
                w,
                peer_ws.get_or_insert_with(|| crate::wrote::peer_windows(layout, session)),
                DIRT_SLACK_MS,
            )
        })
}

/// `HELD_ONCE_LINE` (felt-latency L8): what a failure hold Stop already made
/// says the next time, holding nothing.
const HELD_ONCE_LINE: &str = "sofar: the stop was held once for this with no edit since, so it is not held again: a failure that survives a re-run unchanged may be load-flaky or not this session's — your next edit re-arms it";

/// `holdOnce` (felt-latency L8): Stop's hold, once per failure-only key. A
/// suite that fails at load records no pass however often it re-runs; the
/// second time its lines reach the operator, or ride a write-back hold.
fn hold_once(
    layout: &Layout,
    session: &str,
    gate: crate::checks::StopGate,
) -> crate::checks::StopGate {
    let Some(key) = gate.once.as_deref().filter(|_| gate.blocks) else {
        return gate;
    };
    if crate::wrote::was_held(layout, session, key) {
        let mut lines = gate.lines;
        lines.push(HELD_ONCE_LINE.to_owned());
        return crate::checks::StopGate {
            lines,
            blocks: false,
            ..gate
        };
    }
    crate::wrote::mark_held(layout, session, key);
    gate
}

/// `DIRT_SLACK_MS` (r4-fixes H1): how far before a session's start a
/// git-named file must date to be another session's.
const DIRT_SLACK_MS: f64 = 2_000.0;

/// `stopGateFor` (r3-fixes D10, D11): the test gate's verdict for this
/// session. Edits are the hooks' captures plus what `git status` reports,
/// asked only when the session ran a command; a run counts only once it
/// finished after the newest of those files' mtimes. The suite is the
/// session's own newest test command, else the record's.
#[allow(clippy::too_many_lines, reason = "stopGateFor, step for step")]
fn stop_gate_for(
    root: &Path,
    layout: &Layout,
    slug: &str,
    state: &InitiativeState,
    session: &SessionState,
    outcomes_known: bool,
) -> crate::checks::StopGate {
    let none = crate::checks::StopGate::default();
    let activity = session.activity.as_ref();
    // A capture outside the root is an edit to another repo or another
    // checkout (r4-fixes H18): no test this worktree runs covers it, yet a
    // rule's guard or file mention still matches it by suffix.
    let captured: Vec<String> = activity
        .map(|a| {
            a.files
                .iter()
                .filter(|f| !f.starts_with('+') && crate::checks::inside_root(f, root))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    let commands = activity.map_or(0, |a| a.commands);
    if captured.is_empty() && commands == 0 {
        return none; // no work: no index, no git
    }
    let index = gate_index(layout, slug, state);
    if !crate::checks::rules_can_bear(&index) {
        return none;
    }
    // Git is asked only when a command that may write ran (D23), about the
    // paths a rule can bear on, and again only after another one ran (D26).
    let from_git = git_changes_for(root, layout, &session.id, &index);
    // Git names every dirty file in the worktree, and concurrent sessions
    // share one: a file last written before this session began is another
    // session's edit, never this one's (r4-fixes H1), and so is one written
    // while none of its may-write commands ran (H13). The stat is the one the
    // edit-time read below already paid for. The slack absorbs a filesystem
    // clock coarser than Date.now (Linux stamps mtimes from a lagging tick).
    // Marks from before windows existed keep the H1 rule.
    let started = crate::date::js_date_parse(&session.started).map(|at| at - DIRT_SLACK_MS);
    let windows = if from_git.is_empty() {
        None
    } else {
        crate::wrote::read_windows(layout, &session.id)
    };
    // A dirty file another session's hook captured as it wrote it is that
    // session's edit (r4-fixes H20), whatever window of this one spans it.
    let mut peers: Option<crate::index_tier1::FileIndex> = None;
    let mut peer_ws: Option<Vec<Vec<crate::wrote::WriteWindow>>> = None;
    let mut files: Vec<String> = Vec::new();
    let mut mtimes: std::collections::HashMap<String, f64> = std::collections::HashMap::new();
    let mut edited_at: Option<f64> = None;
    let tagged = captured
        .into_iter()
        .map(|f| (f, false))
        .chain(from_git.into_iter().map(|f| (f, true)));
    for (p, from_tree) in tagged {
        let path = if Path::new(&p).is_absolute() {
            Path::new(&p).to_path_buf()
        } else {
            root.join(&p)
        };
        if let Ok(meta) = std::fs::metadata(&path) {
            let mtime = crate::index_store::mtime_ms_of(&meta);
            if from_tree
                && anothers_dirt(
                    mtime,
                    started,
                    windows.as_deref(),
                    &mut peers,
                    &mut peer_ws,
                    layout,
                    &p,
                    &session.id,
                )
            {
                continue;
            }
            if edited_at.is_none_or(|at| mtime > at) {
                edited_at = Some(mtime);
            }
            mtimes.insert(p.clone(), mtime);
        }
        files.push(p);
    }
    if files.is_empty() {
        return none;
    }
    let known = activity
        .and_then(|a| a.last_test.as_ref())
        .or_else(|| {
            state
                .sessions
                .iter()
                .rev()
                .find_map(|s| s.activity.as_ref().and_then(|a| a.last_test.as_ref()))
        })
        .map(|t| t.cmd.as_str());
    let tests = activity.map_or(&[][..], |a| a.tests_since_edit.as_slice());
    let edits = crate::checks::GateEdits {
        mtimes,
        recent_tests: activity.map(|a| a.recent_tests.clone()).unwrap_or_default(),
        root: Some(root.to_path_buf()),
    };
    let probe = crate::checks::root_probe(root);
    let gate = crate::checks::stop_gate(
        &index,
        &files,
        tests,
        known,
        edited_at,
        &probe,
        outcomes_known,
        Some(&edits),
    );
    let strict_ask = gate.asks && crate::checks::test_gate_holds(root);
    let mut gate = crate::checks::in_mode(gate, root);
    // A hold for failures alone is keyed by its lines at this edit time
    // (felt-latency L8), so Stop holds for it once: a strict ask still holds.
    if gate.blocks && !strict_ask {
        gate.once = Some(crate::wrote::held_key(edited_at, &gate.lines));
    }
    let loss = if crate::checks::test_guard_enabled() {
        stop_test_loss(root, layout, session, &index, &files, &probe)
    } else {
        Vec::new()
    };
    if loss.is_empty() {
        return gate;
    }
    let mut lines = loss;
    lines.extend(gate.lines);
    crate::checks::StopGate {
        lines,
        blocks: true,
        fails: true,
        asks: gate.asks,
        once: None,
    }
}

/// `stopTestLoss` (r4-fixes B3, D20): once per session and test, a test file
/// a ruled check runs that this session's work left with fewer assertion
/// lines than it began with. Git is asked only when the session edited such
/// a file: one bounded log for its base, one diff of those files. Fails open.
fn stop_test_loss(
    root: &Path,
    layout: &Layout,
    session: &SessionState,
    index: &crate::index_tier1::GuardIndex,
    files: &[String],
    probe: crate::checks::PathProbe<'_>,
) -> Vec<String> {
    let asked = crate::wrote::read_loss_asked(layout, &session.id);
    let bound: Vec<crate::checks::BoundTest> =
        crate::checks::bound_tests_touched(index, files, root, probe)
            .into_iter()
            .filter(|b| !asked.contains(&format!("{}\0{}", b.path, b.handle)))
            .collect();
    if bound.is_empty() {
        return Vec::new();
    }
    let Some(base) = crate::checks::session_base(root, &session.started) else {
        return Vec::new();
    };
    let mut paths: Vec<String> = Vec::new();
    for b in &bound {
        if !paths.contains(&b.path) {
            paths.push(b.path.clone());
        }
    }
    let Some(diff) = crate::checks::diff_from(root, &base, &paths) else {
        return Vec::new();
    };
    let (lines, keys) =
        crate::checks::test_loss_lines(&bound, &crate::checks::assertion_delta(&diff));
    crate::wrote::mark_loss_asked(layout, &session.id, &keys);
    lines
}

/// `cursorDebtNote` (r4-fixes A9): Stop's test gate as Stop would run it for
/// this session, its lines as the note's body; `None` when the gate asks
/// nothing or this session already filed one.
fn cursor_debt_note(
    root: &Path,
    layout: &Layout,
    slug: &str,
    state: &InitiativeState,
    session: &SessionState,
) -> Option<String> {
    let gate = stop_gate_for(root, layout, slug, state, session, true);
    if gate.lines.is_empty() {
        return None;
    }
    let head = crate::cursor_debt::debt_note_head(&session.id);
    if state
        .freshness
        .notes
        .iter()
        .any(|n| n.text.starts_with(&head))
    {
        return None;
    }
    Some(crate::cursor_debt::debt_note_text(&session.id, &gate.lines))
}

/// `handleSessionEnd`: on Cursor, the debt note first (r4-fixes A9); then
/// append `session_closed` once.
#[must_use]
pub fn handle_session_end(root: &Path, input: &str) -> CmdResult {
    let layout = Layout::new(root);
    let hook = parse_hook(input);
    let Some(session_id) = str_field(&hook, "session_id") else {
        return silent();
    };
    clear_session_pointer(&layout, session_id); // D29: only when it still names this session
    let Some(slug) = resolve_bound(&layout, session_id) else {
        return silent();
    };
    // `/clear` mints a new id in this same process: hand it this home
    // (r4-fixes A10, the baton carrier in lineage.rs).
    if str_field(&hook, "reason") == Some("clear") {
        let _ = crate::lineage::write_baton(&layout, session_id, &slug);
    }
    let state = fold_state(&layout, &slug);
    let Some(session) = state.sessions.iter().find(|s| s.id == session_id) else {
        return silent();
    };
    if hook_host(&hook).tool == "cursor"
        && crate::cursor_debt::cursor_debt_enabled()
        && slug != QUICK_LANE
        && crate::checks::enforce_enabled()
        && let Some(note) = cursor_debt_note(root, &layout, &slug, &state, session)
    {
        let mut payload = Object::with_capacity(1);
        payload.insert("text", Json::Str(note));
        let _ = append_and_project(&layout, &slug, "note_added", payload, session_id, "hook");
    }
    if session.ended.is_some() {
        return silent();
    }
    let mut payload = Object::with_capacity(1);
    payload.insert(
        "reason",
        Json::Str(str_field(&hook, "reason").unwrap_or("unknown").to_owned()),
    );
    let _ = append_and_project(
        &layout,
        &slug,
        "session_closed",
        payload,
        session_id,
        "hook",
    );
    silent()
}
