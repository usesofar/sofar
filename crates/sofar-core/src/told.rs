//! What a session has already been told (`core/told.ts`, memory-lead 2.1,
//! D6): one entry per (decision, subject) a `PostToolUse` notice named, on a
//! read or an edit. Reads append nothing to the record, so this lives in the
//! derived index, disposable in the safe direction: a lost, corrupt or raced
//! file re-tells a decision and never silences one. `SessionStart` deletes it
//! on `compact` and `clear`, because the context that held the notices is
//! gone.

use std::fs;
use std::path::PathBuf;

use crate::atomic::write_file_atomic;
use crate::json::{self, Json, Object};
use crate::layout::Layout;

const TOLD_DIR: &str = "told";
const TOLD_VERSION: f64 = 1.0;

/// `toldKey`: one told pair; the subject is the repo-relative path the notice named.
#[must_use]
pub fn told_key(decision_id: &str, subject: &str) -> String {
    format!("{decision_id} {subject}")
}

/// `session.replace(/[^A-Za-z0-9_-]/g, '_')`, per UTF-16 unit.
pub(crate) fn safe_session(session: &str) -> String {
    session
        .encode_utf16()
        .map(|u| match char::from_u32(u32::from(u)) {
            Some(c) if c.is_ascii_alphanumeric() || c == '_' || c == '-' => c,
            _ => '_',
        })
        .collect()
}

fn told_file(layout: &Layout, session: &str) -> PathBuf {
    layout
        .index_dir()
        .join(TOLD_DIR)
        .join(format!("{}.json", safe_session(session)))
}

/// `readTold`: the pairs this session was told, in insertion order; empty for
/// `cli` or when nothing usable is on disk.
#[must_use]
pub fn read_told(layout: &Layout, session: &str) -> Vec<String> {
    if session == "cli" {
        return Vec::new();
    }
    let Ok(bytes) = fs::read(told_file(layout, session)) else {
        return Vec::new();
    };
    let Ok(Json::Obj(raw)) = json::parse(&String::from_utf8_lossy(&bytes)) else {
        return Vec::new();
    };
    if raw.get("v") != Some(&Json::Num(TOLD_VERSION)) {
        return Vec::new();
    }
    let Some(told) = raw.get("told").and_then(Json::as_arr) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    for key in told.iter().filter_map(Json::as_str) {
        if !out.iter().any(|k| k == key) {
            out.push(key.to_owned());
        }
    }
    out
}

/// `addTold`: add pairs to the session's set. Silent on failure: the cost of
/// a lost write is one repeat.
pub fn add_told(layout: &Layout, session: &str, keys: &[String]) {
    if session == "cli" || keys.is_empty() {
        return;
    }
    let mut told = read_told(layout, session);
    let mut seen: std::collections::HashSet<String> = told.iter().cloned().collect();
    for key in keys {
        if seen.insert(key.clone()) {
            told.push(key.clone());
        }
    }
    let Ok(dir) = layout.ensure_index_dir() else {
        return;
    };
    if fs::create_dir_all(dir.join(TOLD_DIR)).is_err() {
        return;
    }
    let mut o = Object::with_capacity(2);
    o.insert("v", Json::Num(TOLD_VERSION));
    o.insert("told", Json::Arr(told.into_iter().map(Json::Str).collect()));
    let mut text = json::stringify(&Json::Obj(o));
    text.push('\n');
    let _ = write_file_atomic(&told_file(layout, session), text.as_bytes());
}

/// `clearTold`: forget what the session was told (its context was compacted or cleared).
pub fn clear_told(layout: &Layout, session: &str) {
    let _ = fs::remove_file(told_file(layout, session));
}

// ---------------------------------------------------------------------------
// Asks the quiet Stop left for the next prompt (`core/told.ts`, invisible-layer 1.3).

const ASKS_DIR: &str = "asks";
const ASKS_VERSION: f64 = 1.0;

/// `askToldKey`: the told key an ask is remembered by.
#[must_use]
pub fn ask_told_key(line: &str) -> String {
    format!("?{line}")
}

fn asks_file(layout: &Layout, session: &str) -> PathBuf {
    layout
        .index_dir()
        .join(ASKS_DIR)
        .join(format!("{}.json", safe_session(session)))
}

fn read_asks(path: &std::path::Path) -> Vec<String> {
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    let Ok(Json::Obj(raw)) = json::parse(&String::from_utf8_lossy(&bytes)) else {
        return Vec::new();
    };
    if raw.get("v") != Some(&Json::Num(ASKS_VERSION)) {
        return Vec::new();
    }
    raw.get("asks")
        .and_then(Json::as_arr)
        .map(|a| {
            a.iter()
                .filter_map(Json::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// `deferAsks`: leave `lines` for the session's next prompt, minus any this
/// context was already told. Returns what was left.
pub fn defer_asks(layout: &Layout, session: &str, lines: &[String]) -> Vec<String> {
    if session == "cli" {
        return Vec::new();
    }
    let told = read_told(layout, session);
    let mut fresh: Vec<String> = Vec::new();
    for line in lines {
        if !crate::text::js_trim(line).is_empty()
            && !fresh.contains(line)
            && !told.contains(&ask_told_key(line))
        {
            fresh.push(line.clone());
        }
    }
    if fresh.is_empty() {
        return Vec::new();
    }
    let path = asks_file(layout, session);
    let mut asks = read_asks(&path);
    for line in &fresh {
        if !asks.contains(line) {
            asks.push(line.clone());
        }
    }
    let Ok(dir) = layout.ensure_index_dir() else {
        return Vec::new();
    };
    if fs::create_dir_all(dir.join(ASKS_DIR)).is_err() {
        return Vec::new();
    }
    let mut o = Object::with_capacity(2);
    o.insert("v", Json::Num(ASKS_VERSION));
    o.insert("asks", Json::Arr(asks.into_iter().map(Json::Str).collect()));
    let mut text = json::stringify(&Json::Obj(o));
    text.push('\n');
    if write_file_atomic(&path, text.as_bytes()).is_err() {
        return Vec::new();
    }
    let keys: Vec<String> = fresh.iter().map(|l| ask_told_key(l)).collect();
    add_told(layout, session, &keys);
    fresh
}

/// `takeAsks`: the asks waiting for this session, removed as they are read.
#[must_use]
pub fn take_asks(layout: &Layout, session: &str) -> Vec<String> {
    if session == "cli" {
        return Vec::new();
    }
    let path = asks_file(layout, session);
    let asks = read_asks(&path);
    let _ = fs::remove_file(&path);
    asks
}

// ---------------------------------------------------------------------------
// Fragments with validity epochs (`core/told.ts`, r4-fixes A4).

/// `toldLinesEnabled`: `SOFAR_TOLD_LINES=off` (also `0`, `false`) is the
/// ablation arm — 0.34's per-(entry, path) set, stateless state lines.
#[must_use]
pub fn told_lines_enabled() -> bool {
    let Some(raw) = std::env::var_os("SOFAR_TOLD_LINES") else {
        return true;
    };
    let v = crate::text::js_trim(&raw.to_string_lossy()).to_lowercase();
    !(v == "off" || v == "0" || v == "false")
}

/// `readNoticesEnabled` (invisible-layer 1.4, D1): read-time surfacing is off
/// unless `SOFAR_READ_NOTICES` is `on` (also `1`, `true`).
#[must_use]
pub fn read_notices_enabled() -> bool {
    let Some(raw) = std::env::var_os("SOFAR_READ_NOTICES") else {
        return false;
    };
    let v = crate::text::js_trim(&raw.to_string_lossy()).to_lowercase();
    v == "on" || v == "1" || v == "true"
}

/// `entryToldKey`: an entry whose text this context holds.
#[must_use]
pub fn entry_told_key(id: &str) -> String {
    format!("@{id}")
}

/// `pointToldKey`: an entry a notice told at the point of use.
#[must_use]
pub fn point_told_key(id: &str) -> String {
    format!("!{id}")
}

/// `fragmentEpoch`: the epoch a state fragment was last told at.
#[must_use]
pub fn fragment_epoch(told: &[String], name: &str) -> Option<String> {
    let prefix = format!("{name}=");
    told.iter()
        .find_map(|k| k.strip_prefix(&prefix).map(str::to_owned))
}

/// `REPEAT_FRAGMENT` (quieter-layer 2.4): the previous prompt's standing-state
/// lines — conflict, crossed rule, reachable peer, parallel wrap — as 8-hex
/// sha256 prefixes. A line printed word for word last prompt stays silent.
pub const REPEAT_FRAGMENT: &str = "repeat";

fn line_digest(line: &str) -> String {
    let mut hex = crate::sha256::hex_digest(line.as_bytes());
    hex.truncate(8);
    hex
}

/// `unrepeated`: the lines the previous prompt did not print, and the
/// fragment's new epoch (`None` when there are none). `told` `None` —
/// `SOFAR_TOLD_LINES=off` — keeps every line.
#[must_use]
pub fn unrepeated(told: Option<&[String]>, lines: &[String]) -> (Vec<String>, Option<String>) {
    let Some(told) = told else {
        return (lines.to_vec(), None);
    };
    let before_epoch = fragment_epoch(told, REPEAT_FRAGMENT).unwrap_or_default();
    let before: Vec<&str> = before_epoch.split(',').filter(|d| !d.is_empty()).collect();
    let digests: Vec<String> = lines.iter().map(|l| line_digest(l)).collect();
    let fresh = lines
        .iter()
        .zip(&digests)
        .filter(|(_, d)| !before.contains(&d.as_str()))
        .map(|(l, _)| l.clone())
        .collect();
    let mut unique: Vec<&str> = Vec::new();
    for d in &digests {
        if !unique.contains(&d.as_str()) {
            unique.push(d);
        }
    }
    let epoch = (!unique.is_empty()).then(|| unique.join(","));
    (fresh, epoch)
}

/// `setFragment`: set a state fragment's epoch (`None` forgets it). Silent on
/// failure: a lost write re-tells.
pub fn set_fragment(layout: &Layout, session: &str, name: &str, epoch: Option<&str>) {
    update_told(layout, session, &[], &[(name, epoch)]);
}

/// `updateTold`: one read and one write for a hook's whole update — add
/// `keys`, then set each fragment in order (`None` forgets it).
pub fn update_told(
    layout: &Layout,
    session: &str,
    keys: &[String],
    fragments: &[(&str, Option<&str>)],
) {
    if session == "cli" || (keys.is_empty() && fragments.is_empty()) {
        return;
    }
    let mut told = read_told(layout, session);
    for key in keys {
        if !told.contains(key) {
            told.push(key.clone());
        }
    }
    for (name, epoch) in fragments {
        let prefix = format!("{name}=");
        told.retain(|k| !k.starts_with(&prefix));
        if let Some(epoch) = epoch {
            told.push(format!("{prefix}{epoch}"));
        }
    }
    let Ok(dir) = layout.ensure_index_dir() else {
        return;
    };
    if fs::create_dir_all(dir.join(TOLD_DIR)).is_err() {
        return;
    }
    let mut o = Object::with_capacity(2);
    o.insert("v", Json::Num(TOLD_VERSION));
    o.insert("told", Json::Arr(told.into_iter().map(Json::Str).collect()));
    let mut text = json::stringify(&Json::Obj(o));
    text.push('\n');
    let _ = write_file_atomic(&told_file(layout, session), text.as_bytes());
}

/// `renderedEntryIds`: the event ids of this record's entries a rendered
/// digest holds — every line starting `- [D<n>` (optionally `·xxxx`) `]` or
/// `- [M<n>]`, `n` 1–6 digits with no leading zero.
#[must_use]
pub fn rendered_entry_ids(state: &crate::fold::InitiativeState, text: &str) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for line in text.split('\n') {
        let Some(rest) = line.strip_prefix("- [") else {
            continue;
        };
        let mut chars = rest.chars();
        let Some(kind) = chars.next().filter(|c| *c == 'D' || *c == 'M') else {
            continue;
        };
        let after = &rest[1..];
        let digits: String = after.chars().take_while(char::is_ascii_digit).collect();
        if digits.is_empty() || digits.len() > 6 || digits.starts_with('0') {
            continue;
        }
        let tail = &after[digits.len()..];
        let closes = tail.starts_with(']')
            || tail.strip_prefix('·').is_some_and(|t| {
                let sfx: Vec<char> = t.chars().take(5).collect();
                sfx.len() == 5
                    && sfx[..4]
                        .iter()
                        .all(|c| c.is_ascii_digit() || c.is_ascii_lowercase())
                    && sfx[4] == ']'
            });
        if !closes {
            continue;
        }
        let Ok(n) = digits.parse::<usize>() else {
            continue;
        };
        let id = if kind == 'D' {
            state.decisions.get(n - 1).map(|d| d.id.clone())
        } else {
            state.memories.get(n - 1).map(|m| m.id.clone())
        };
        if let Some(id) = id
            && !ids.contains(&id)
        {
            ids.push(id);
        }
    }
    ids
}

/// `debtBand`: 5–9 → 5, 10–19 → 10, 20–39 → 20 …
#[must_use]
pub fn debt_band(debt: u64) -> u64 {
    let mut band = 5;
    while band * 2 <= debt {
        band *= 2;
    }
    band
}

#[cfg(test)]
mod fragment_tests {
    use super::*;

    #[test]
    fn bands_double_from_five() {
        assert_eq!(debt_band(5), 5);
        assert_eq!(debt_band(9), 5);
        assert_eq!(debt_band(10), 10);
        assert_eq!(debt_band(39), 20);
        assert_eq!(debt_band(40), 40);
    }

    #[test]
    fn deferred_asks_ride_one_prompt_in_the_typescript_bytes() {
        let dir = crate::testing::scratch_dir("told-asks");
        let layout = Layout::new(&dir);
        let ask = "sofar: run the suite".to_owned();
        assert_eq!(
            defer_asks(&layout, "s1", &[ask.clone(), String::new(), ask.clone()]),
            vec![ask.clone()]
        );
        // The file `deferAsks` writes, byte for byte (quiet-stop.test.ts pins the same).
        assert_eq!(
            fs::read_to_string(asks_file(&layout, "s1")).unwrap(),
            "{\"v\":1,\"asks\":[\"sofar: run the suite\"]}\n"
        );
        assert!(read_told(&layout, "s1").contains(&ask_told_key(&ask)));
        assert!(defer_asks(&layout, "s1", std::slice::from_ref(&ask)).is_empty());
        assert_eq!(take_asks(&layout, "s1"), vec![ask]);
        assert!(take_asks(&layout, "s1").is_empty());
        assert!(defer_asks(&layout, "cli", &["x".to_owned()]).is_empty());
    }

    #[test]
    fn a_fragment_epoch_is_read_by_name() {
        let told = vec!["recall prompt".to_owned(), "push=main@abc:-".to_owned()];
        assert_eq!(fragment_epoch(&told, "push").as_deref(), Some("main@abc:-"));
        assert_eq!(fragment_epoch(&told, "debt"), None);
    }
}
