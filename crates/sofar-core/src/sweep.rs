//! The supersession sweep (`core/sweep.ts`, r4-fixes A6): Δold/Δnew tokens of
//! a replaced and a replacing rule, one `git grep -n -i -w -F` over the
//! rule's scope, ≤5 sites plus a count or the new version absent, worded
//! "check". Stop speaks it only riding a block that already exists (R14).
//! `SOFAR_SWEEP=off`.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::{Command, Stdio};

use crate::distinctive::{DF_MAX, Token, distinctive_tokens, holds_word, shaped, token_keys};
use crate::fold::{DecisionState, InitiativeState};
use crate::guards::{CompiledGuard, GuardDomain, guard_matches, parse_guard};
use crate::projections::handle_at;
use crate::text::{cmp_utf16, one_line, utf16_len, utf16_prefix};

pub const SWEEP_SITES_MAX: usize = 5;
pub const SWEEP_TOKENS_MAX: usize = 12;
pub const SWEEP_DECISIONS_MAX: usize = 3;
const SITE_TEXT_MAX: usize = 100;
const GREP_BUFFER_MAX: usize = 16 * 1024 * 1024;

/// `sweepEnabled`.
#[must_use]
pub fn sweep_enabled() -> bool {
    std::env::var("SOFAR_SWEEP").as_deref() != Ok("off")
}

/// `GrepLine`: one line `git grep -n` printed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrepLine {
    pub path: String,
    pub line: u64,
    pub text: String,
}

fn version_text(d: &DecisionState) -> String {
    format!("{}\n{}", d.rule.as_deref().unwrap_or(""), d.chose)
}

/// `deltaTokens`: (Δold, Δnew).
#[must_use]
pub fn delta_tokens(older: &DecisionState, newer: &DecisionState) -> (Vec<Token>, Vec<Token>) {
    let a = version_text(older);
    let b = version_text(newer);
    let in_a = token_keys(&a);
    let in_b = token_keys(&b);
    let pick = |text: &str, other: &HashSet<String>| -> Vec<Token> {
        distinctive_tokens(text)
            .into_iter()
            .filter(|t| !other.contains(&t.key))
            .take(SWEEP_TOKENS_MAX)
            .collect()
    };
    (pick(&a, &in_b), pick(&b, &in_a))
}

/// `sweepScope`: the path guards either version declared, else the tree;
/// never the record.
fn sweep_scope(older: &DecisionState, newer: &DecisionState) -> impl Fn(&str) -> bool {
    let guards: Vec<CompiledGuard> = [newer.guard.as_deref(), older.guard.as_deref()]
        .into_iter()
        .flatten()
        .filter_map(parse_guard)
        .filter(|g| g.domain == GuardDomain::Path)
        .collect();
    move |path: &str| {
        if path == ".sofar" || path.starts_with(".sofar/") {
            return false;
        }
        guards.is_empty() || guards.iter().any(|g| guard_matches(g, path))
    }
}

/// `Sweep`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sweep {
    pub sites: Vec<GrepLine>,
    pub files: usize,
    pub absent: Vec<Token>,
}

/// `sweep`: one supersession, through `grep`.
pub fn sweep(
    older: &DecisionState,
    newer: &DecisionState,
    grep: &mut dyn FnMut(&[String]) -> Option<Vec<GrepLine>>,
) -> Option<Sweep> {
    let (old, new) = delta_tokens(older, newer);
    if old.is_empty() && new.is_empty() {
        return None;
    }
    let all: Vec<&Token> = old.iter().chain(new.iter()).collect();
    let keys: Vec<String> = all.iter().map(|t| t.key.clone()).collect();
    let found = grep(&keys)?;
    let in_scope = sweep_scope(older, newer);
    let lines: Vec<GrepLine> = found.into_iter().filter(|l| in_scope(&l.path)).collect();
    let mut files: HashMap<&str, HashSet<&str>> = HashMap::new();
    let holds: Vec<Vec<&str>> = lines
        .iter()
        .map(|l| {
            let held: Vec<&str> = all
                .iter()
                .filter(|t| holds_word(&l.text, &t.key))
                .map(|t| t.key.as_str())
                .collect();
            for k in &held {
                files.entry(k).or_default().insert(l.path.as_str());
            }
            held
        })
        .collect();
    let df = |key: &str| files.get(key).map_or(0, HashSet::len);
    let old_keys: HashSet<&str> = old
        .iter()
        .filter(|t| df(&t.key) <= DF_MAX && shaped(t.cls))
        .map(|t| t.key.as_str())
        .collect();
    let new_kept: Vec<&Token> = new.iter().filter(|t| df(&t.key) <= DF_MAX).collect();
    let sites: Vec<GrepLine> = lines
        .iter()
        .zip(&holds)
        .filter(|(_, h)| h.iter().any(|k| old_keys.contains(k)))
        .map(|(l, _)| l.clone())
        .collect();
    let absent: Vec<Token> = if !new_kept.is_empty() && new_kept.iter().all(|t| df(&t.key) == 0) {
        new_kept.into_iter().cloned().collect()
    } else {
        Vec::new()
    };
    if sites.is_empty() && absent.is_empty() {
        return None;
    }
    let files = sites
        .iter()
        .map(|s| s.path.as_str())
        .collect::<HashSet<_>>()
        .len();
    Some(Sweep {
        sites,
        files,
        absent,
    })
}

/// `parseGrep`: `path\0line\0text` records, one per line.
#[must_use]
pub fn parse_grep(out: &str) -> Vec<GrepLine> {
    let mut lines = Vec::new();
    for record in out.split('\n') {
        let mut parts = record.splitn(3, '\0');
        let (Some(path), Some(line), Some(text)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let Ok(line) = line.parse::<u64>() else {
            continue;
        };
        lines.push(GrepLine {
            path: path.to_owned(),
            line,
            text: text.to_owned(),
        });
    }
    lines
}

/// `gitGrep`: tracked and untracked files of the working tree, binaries
/// skipped, the record excluded. Exit 1 is "no line matched".
#[must_use]
pub fn git_grep(root: &Path, keys: &[String]) -> Option<Vec<GrepLine>> {
    if keys.is_empty() {
        return Some(Vec::new());
    }
    let mut cmd = Command::new("git");
    cmd.current_dir(root).args([
        "grep",
        "-n",
        "-I",
        "-i",
        "-w",
        "-F",
        "-z",
        "--untracked",
        "--no-color",
    ]);
    for k in keys {
        cmd.arg("-e").arg(k);
    }
    cmd.args(["--", ".", ":(exclude).sofar"])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    let out = cmd.output().ok()?;
    match out.status.code() {
        Some(0) => {}
        Some(1) => return Some(Vec::new()),
        _ => return None,
    }
    if out.stdout.len() > GREP_BUFFER_MAX {
        return None;
    }
    Some(parse_grep(&String::from_utf8_lossy(&out.stdout)))
}

fn clip_site(text: &str) -> String {
    let t = one_line(text);
    if utf16_len(&t) > SITE_TEXT_MAX {
        format!("{}…", utf16_prefix(&t, SITE_TEXT_MAX - 1))
    } else {
        t
    }
}

/// `sweepLines`.
#[must_use]
pub fn sweep_lines(new_handle: &str, old_handle: &str, s: &Sweep) -> Vec<String> {
    let mut lines = Vec::new();
    if !s.sites.is_empty() {
        lines.push(format!(
            "sofar: {new_handle} replaced {old_handle}, and {} line(s) in {} file(s) it governs still carry words only {old_handle} used — check each; keep a line only where {new_handle} still allows it:",
            s.sites.len(),
            s.files
        ));
        for site in s.sites.iter().take(SWEEP_SITES_MAX) {
            lines.push(format!(
                "  {}:{}: {}",
                site.path,
                site.line,
                clip_site(&site.text)
            ));
        }
        if s.sites.len() > SWEEP_SITES_MAX {
            lines.push(format!(
                "  …and {} more line(s).",
                s.sites.len() - SWEEP_SITES_MAX
            ));
        }
    }
    if !s.absent.is_empty() {
        let words = s
            .absent
            .iter()
            .take(4)
            .map(|t| format!("`{}`", t.text))
            .collect::<Vec<_>>()
            .join(", ");
        lines.push(format!(
            "sofar: none of {new_handle}'s own words ({words}) appear in the files it governs — check that it is implemented."
        ));
    }
    lines.push(format!(
        "sofar: once checked, `sofar migrated {new_handle}` records it."
    ));
    lines
}

/// `retiredBy`: the ordinal a decision's supersession retired, when it took.
#[must_use]
pub fn retired_by(state: &InitiativeState, ordinal: usize) -> Option<usize> {
    let d = state.decisions.get(ordinal.checked_sub(1)?)?;
    let digits = d.supersedes.as_deref()?.strip_prefix('D')?;
    if digits.is_empty() || digits.starts_with('0') || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let k: usize = digits.parse().ok()?;
    let target = state.decisions.get(k.checked_sub(1)?)?;
    (k < ordinal && target.superseded_by == Some(ordinal as u64)).then_some(k)
}

/// `sweepSupersessions`.
pub fn sweep_supersessions(
    state: &InitiativeState,
    ordinals: &[usize],
    grep: &mut dyn FnMut(&[String]) -> Option<Vec<GrepLine>>,
) -> Vec<String> {
    let mut lines = Vec::new();
    let mut swept = 0;
    for &n in ordinals {
        if swept >= SWEEP_DECISIONS_MAX {
            break;
        }
        let Some(newer) = n.checked_sub(1).and_then(|i| state.decisions.get(i)) else {
            continue;
        };
        let Some(k) = retired_by(state, n) else {
            continue;
        };
        if newer.migrated {
            continue;
        }
        let found = sweep(&state.decisions[k - 1], newer, grep);
        swept += 1;
        if let Some(s) = found {
            lines.extend(sweep_lines(
                &handle_at(&state.decisions, n),
                &handle_at(&state.decisions, k),
                &s,
            ));
        }
    }
    lines
}

/// `stopSweepLines`: the supersessions logged since this session began,
/// newest first, that no `sofar migrated` answered.
#[must_use]
pub fn stop_sweep_lines(
    root: &Path,
    state: &InitiativeState,
    session_started: &str,
) -> Vec<String> {
    if !sweep_enabled() {
        return Vec::new();
    }
    let ordinals: Vec<usize> = (1..=state.decisions.len())
        .rev()
        .filter(|&n| {
            let d = &state.decisions[n - 1];
            !cmp_utf16(&d.ts, session_started).is_lt()
                && !d.migrated
                && retired_by(state, n).is_some()
        })
        .collect();
    if ordinals.is_empty() {
        return Vec::new();
    }
    sweep_supersessions(state, &ordinals, &mut |keys| git_grep(root, keys))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grep_output_parses_as_git_prints_it() {
        assert_eq!(
            parse_grep("src/a.ts\x0012\x00const x = 1\nb c.ts\x003\x00y\n"),
            [
                GrepLine {
                    path: "src/a.ts".into(),
                    line: 12,
                    text: "const x = 1".into()
                },
                GrepLine {
                    path: "b c.ts".into(),
                    line: 3,
                    text: "y".into()
                },
            ]
        );
    }
}
