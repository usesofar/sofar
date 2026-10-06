//! The rejected- and retired-token tripwire (`core/tripwire.ts`, r4-fixes
//! A7), warn only: the token sets the scope tier keeps per ruled decision,
//! the added and removed text of one edit, the hits inside each rule's scope,
//! and the line. `SOFAR_TRIPWIRE=off|rejected|retired`.

use std::collections::{HashMap, HashSet};

use crate::distinctive::{Token, distinctive_tokens, shaped, token_keys};
use crate::guards::{CompiledGuard, GuardDomain, guard_matches, parse_guard};
use crate::index_tier1::ScopedDecision;
use crate::json::{Json, Object};
use crate::rule_fidelity::quote_clause;
use crate::text::{one_line, utf16_prefix};
use crate::told::told_key;

/// `TripwireMode`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TripwireMode {
    Both,
    Rejected,
    Retired,
    Off,
}

/// `tripwireMode`.
#[must_use]
pub fn tripwire_mode() -> TripwireMode {
    match std::env::var("SOFAR_TRIPWIRE").as_deref() {
        Ok("off") => TripwireMode::Off,
        Ok("rejected") => TripwireMode::Rejected,
        Ok("retired") => TripwireMode::Retired,
        _ => TripwireMode::Both,
    }
}

pub const TRIPWIRE_TOKENS_MAX: usize = 12;
pub const TRIPWIRE_RECORD_DF_MAX: usize = 2;
pub const TRIPWIRE_LINES_MAX: usize = 2;
pub const TRIPWIRE_TEXT_MAX: usize = 65_536;
const TOKENS_PER_LINE: usize = 3;

fn shaped_tokens(text: &str) -> Vec<Token> {
    distinctive_tokens(text)
        .into_iter()
        .filter(|t| shaped(t.cls))
        .collect()
}

/// `rejectedTokens`: the shaped tokens of `over` that chose, rule and quote never write.
#[must_use]
pub fn rejected_tokens(
    chose: &str,
    over: &str,
    rule: Option<&str>,
    quote: Option<&str>,
) -> Vec<String> {
    let own = token_keys(&format!(
        "{chose}\n{}\n{}",
        rule.unwrap_or(""),
        quote.unwrap_or("")
    ));
    shaped_tokens(over)
        .into_iter()
        .filter(|t| !own.contains(&t.key))
        .take(TRIPWIRE_TOKENS_MAX)
        .map(|t| t.text)
        .collect()
}

/// `retiredTokens`: what the replaced entry retired, then its rule's shaped
/// tokens, less every word the new version writes.
#[must_use]
pub fn retired_tokens(
    older_rule: Option<&str>,
    older_retired: Option<&[String]>,
    chose: &str,
    rule: Option<&str>,
    quote: Option<&str>,
) -> Vec<String> {
    let own = token_keys(&format!(
        "{chose}\n{}\n{}",
        rule.unwrap_or(""),
        quote.unwrap_or("")
    ));
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let candidates = older_retired.unwrap_or(&[]).iter().cloned().chain(
        shaped_tokens(older_rule.unwrap_or(""))
            .into_iter()
            .map(|t| t.text),
    );
    for text in candidates {
        let key = text.to_ascii_lowercase();
        if seen.contains(&key) || own.contains(&key) {
            continue;
        }
        seen.insert(key);
        out.push(text);
        if out.len() >= TRIPWIRE_TOKENS_MAX * 2 {
            break;
        }
    }
    out
}

/// `EditText`: one file one edit wrote.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditText {
    pub path: String,
    pub added: String,
    pub removed: String,
}

fn str_of(v: Option<&Json>) -> String {
    v.and_then(Json::as_str).unwrap_or("").to_owned()
}

/// `structuredPatch`.
fn structured_patch(response: Option<&Json>) -> Option<(String, String)> {
    let hunks = response
        .and_then(Json::as_obj)?
        .get("structuredPatch")?
        .as_arr()?;
    let mut added: Vec<&str> = Vec::new();
    let mut removed: Vec<&str> = Vec::new();
    for hunk in hunks {
        let Some(lines) = hunk
            .as_obj()
            .and_then(|h| h.get("lines"))
            .and_then(Json::as_arr)
        else {
            continue;
        };
        for line in lines.iter().filter_map(Json::as_str) {
            if let Some(rest) = line.strip_prefix('+') {
                added.push(rest);
            } else if let Some(rest) = line.strip_prefix('-') {
                removed.push(rest);
            }
        }
    }
    Some((added.join("\n"), removed.join("\n")))
}

/// `patchTexts`: each file an `apply_patch` body writes, with its `+` and `-` lines.
#[must_use]
pub fn patch_texts(patch: &str) -> Vec<EditText> {
    let mut out: Vec<EditText> = Vec::new();
    let mut cur: Option<(String, Vec<&str>, Vec<&str>)> = None;
    let flush = |cur: &mut Option<(String, Vec<&str>, Vec<&str>)>, out: &mut Vec<EditText>| {
        if let Some((path, added, removed)) = cur.take() {
            out.push(EditText {
                path,
                added: added.join("\n"),
                removed: removed.join("\n"),
            });
        }
    };
    for raw in patch.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        let header = ["*** Add File: ", "*** Update File: ", "*** Delete File: "]
            .iter()
            .find_map(|h| line.strip_prefix(h));
        if let Some(named) = header {
            flush(&mut cur, &mut out);
            let file = crate::text::js_trim(named);
            if !file.is_empty() {
                cur = Some((file.to_owned(), Vec::new(), Vec::new()));
            }
            continue;
        }
        if let Some(to) = line.strip_prefix("*** Move to: ") {
            let to = crate::text::js_trim(to);
            if let Some(c) = cur.as_mut()
                && !to.is_empty()
            {
                to.clone_into(&mut c.0);
            }
            continue;
        }
        if line.starts_with("*** ") {
            continue;
        }
        let Some(c) = cur.as_mut() else {
            continue;
        };
        if let Some(rest) = line.strip_prefix('+') {
            c.1.push(rest);
        } else if let Some(rest) = line.strip_prefix('-') {
            c.2.push(rest);
        }
    }
    flush(&mut cur, &mut out);
    out
}

/// `editTexts`: what one `PostToolUse` edit added and removed, per file.
#[must_use]
pub fn edit_texts(hook: &Object) -> Vec<EditText> {
    let tool = hook.get("tool_name").and_then(Json::as_str);
    let empty = Object::new();
    let input = hook
        .get("tool_input")
        .and_then(Json::as_obj)
        .unwrap_or(&empty);
    if tool == Some("apply_patch") {
        return input
            .get("command")
            .and_then(Json::as_str)
            .map(patch_texts)
            .unwrap_or_default();
    }
    if !matches!(tool, Some("Edit" | "MultiEdit" | "Write")) {
        return Vec::new();
    }
    let Some(path) = input
        .get("file_path")
        .and_then(Json::as_str)
        .filter(|p| !p.is_empty())
    else {
        return Vec::new();
    };
    let path = path.to_owned();
    let response = hook.get("tool_response");
    if let Some((added, removed)) = structured_patch(response) {
        return vec![EditText {
            path,
            added,
            removed,
        }];
    }
    // Cursor folds an edit into Write on some builds: old/new strings, no content.
    if tool == Some("Write")
        && input.get("content").and_then(Json::as_str).is_none()
        && let Some(new) = input.get("new_string").and_then(Json::as_str)
    {
        return vec![EditText {
            path,
            added: new.to_owned(),
            removed: str_of(input.get("old_string")),
        }];
    }
    match tool {
        Some("Write") => {
            let original = response
                .and_then(Json::as_obj)
                .map(|r| str_of(r.get("originalFile")))
                .unwrap_or_default();
            vec![EditText {
                path,
                added: str_of(input.get("content")),
                removed: original,
            }]
        }
        Some("Edit") => vec![EditText {
            path,
            added: str_of(input.get("new_string")),
            removed: str_of(input.get("old_string")),
        }],
        _ => {
            let edits: Vec<&Object> = input
                .get("edits")
                .and_then(Json::as_arr)
                .map(|a| a.iter().filter_map(Json::as_obj).collect())
                .unwrap_or_default();
            vec![EditText {
                path,
                added: edits
                    .iter()
                    .map(|e| str_of(e.get("new_string")))
                    .collect::<Vec<_>>()
                    .join("\n"),
                removed: edits
                    .iter()
                    .map(|e| str_of(e.get("old_string")))
                    .collect::<Vec<_>>()
                    .join("\n"),
            }]
        }
    }
}

/// `TripwireHit`.
#[derive(Debug, Clone)]
pub struct TripwireHit<'a> {
    pub decision: &'a ScopedDecision,
    pub rejected: bool,
    pub tokens: Vec<String>,
    pub path: String,
}

/// `tripwireSubject`: the told-set subject of one token.
#[must_use]
pub fn tripwire_subject(token: &str) -> String {
    format!("tripwire:{}", token.to_ascii_lowercase())
}

/// `tripwireHits`: the hits of one call's edits against the in-force rules,
/// told pairs left out.
#[must_use]
#[allow(
    clippy::implicit_hasher,
    clippy::too_many_lines,
    reason = "a verbatim port of tripwireHits; the told set is the hook's own"
)]
pub fn tripwire_hits<'a>(
    scoped: &'a [ScopedDecision],
    edits: &[EditText],
    rel: impl Fn(&str) -> Option<String>,
    told: &HashSet<String>,
    mode: TripwireMode,
) -> Vec<TripwireHit<'a>> {
    if mode == TripwireMode::Off {
        return Vec::new();
    }
    let rules: Vec<&ScopedDecision> = scoped
        .iter()
        .filter(|d| {
            d.rule.is_some()
                && d.superseded_by.is_none()
                && d.until.is_none()
                && (d.rejected.is_some() || d.retired.is_some())
        })
        .collect();
    if rules.is_empty() {
        return Vec::new();
    }
    let mut vocab: Option<Vec<HashSet<String>>> = None;
    let mut df: HashMap<String, usize> = HashMap::new();
    let mut common = |token: &str| -> bool {
        let key = token.to_ascii_lowercase();
        let n = *df.entry(key.clone()).or_insert_with(|| {
            let v = vocab.get_or_insert_with(|| {
                scoped
                    .iter()
                    .map(|d| {
                        token_keys(&format!(
                            "{}\n{}\n{}",
                            d.rule.as_deref().unwrap_or(""),
                            d.chose,
                            d.over
                        ))
                    })
                    .collect()
            });
            v.iter().filter(|keys| keys.contains(&key)).count()
        });
        n > TRIPWIRE_RECORD_DF_MAX
    };
    let mut guards: HashMap<String, Option<CompiledGuard>> = HashMap::new();
    let mut hits: Vec<TripwireHit<'a>> = Vec::new();
    for edit in edits {
        let Some(path) = rel(&edit.path) else {
            continue;
        };
        let removed = token_keys(&utf16_prefix(&edit.removed, TRIPWIRE_TEXT_MAX));
        let added: HashSet<String> = token_keys(&utf16_prefix(&edit.added, TRIPWIRE_TEXT_MAX))
            .into_iter()
            .filter(|k| !removed.contains(k))
            .collect();
        if added.is_empty() {
            continue;
        }
        for d in &rules {
            let mut sets: Vec<(bool, &Vec<String>)> = Vec::new();
            if mode != TripwireMode::Retired
                && let Some(r) = &d.rejected
            {
                sets.push((true, r));
            }
            if mode != TripwireMode::Rejected
                && let Some(r) = &d.retired
            {
                sets.push((false, r));
            }
            let mut found: Option<(bool, Vec<String>)> = None;
            for (rejected, tokens) in sets {
                let picked: Vec<String> = tokens
                    .iter()
                    .filter(|t| {
                        added.contains(&t.to_ascii_lowercase())
                            && !told.contains(&told_key(&d.id, &tripwire_subject(t)))
                            && !common(t)
                    })
                    .cloned()
                    .collect();
                if !picked.is_empty() {
                    found = Some((rejected, picked));
                    break;
                }
            }
            let Some((rejected, tokens)) = found else {
                continue;
            };
            if let Some(spec) = &d.guard {
                let g = guards
                    .entry(spec.clone())
                    .or_insert_with(|| parse_guard(spec));
                match g {
                    Some(g) if g.domain == GuardDomain::Path && guard_matches(g, &path) => {}
                    _ => continue,
                }
            }
            let own = shaped_tokens(&format!("{}\n{}", d.rule.as_deref().unwrap_or(""), d.chose));
            if own.iter().any(|t| added.contains(&t.key)) {
                continue;
            }
            hits.push(TripwireHit {
                decision: d,
                rejected,
                tokens: tokens.into_iter().take(TOKENS_PER_LINE).collect(),
                path: path.clone(),
            });
        }
    }
    hits
}

fn rule_text(d: &ScopedDecision) -> String {
    let raw = d.rule.as_deref().unwrap_or("");
    let rule = one_line(raw);
    match &d.quote {
        None => format!("\"{rule}\""),
        Some(quote) => format!("\"{rule}\" — {}", quote_clause(raw, quote)),
    }
}

/// `tripwireLine`.
#[must_use]
pub fn tripwire_line(hit: &TripwireHit<'_>, slug: &str) -> String {
    let d = hit.decision;
    let ordinal = crate::json::number_to_string(d.ordinal);
    let suffix = crate::projections::handle_suffix(&d.id);
    let handle = if d.initiative == slug {
        format!("D{ordinal}·{suffix}")
    } else {
        format!("{} D{ordinal}·{suffix}", d.initiative)
    };
    let words = hit
        .tokens
        .iter()
        .map(|t| format!("`{t}`"))
        .collect::<Vec<_>>()
        .join(", ");
    let what = if hit.rejected {
        format!("the option [{handle}] turned down")
    } else {
        format!("which only a version [{handle}] replaced used")
    };
    format!(
        "sofar: this edit to {} adds {words}, {what}. Its standing rule: {}. If the work must change it, file a rule that supersedes {handle}.",
        hit.path,
        rule_text(d)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sets_follow_the_typescript() {
        assert_eq!(
            rejected_tokens(
                "allocate by FEFO",
                "FIFO, or a LIFO_QUEUE",
                Some("Allocate by FEFO."),
                None
            ),
            ["FIFO", "LIFO_QUEUE"]
        );
        let r2 = retired_tokens(
            Some("Retry at +1, +3, +7 days: 24h, 72h, 168h."),
            None,
            "retry at 48h",
            Some("Retry at 48h, never before retryAfter."),
            None,
        );
        assert_eq!(r2, ["24h", "72h", "168h"]);
    }

    #[test]
    fn a_patch_splits_per_file_and_a_move_writes_its_destination() {
        let patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-const A = 1\n+const A = FIFO\n*** Add File: src/b.ts\n+new file\n*** Update File: src/c.ts\n*** Move to: src/d.ts\n+moved\n*** End Patch";
        let got: Vec<(String, String, String)> = patch_texts(patch)
            .into_iter()
            .map(|e| (e.path, e.added, e.removed))
            .collect();
        let want: Vec<(String, String, String)> = [
            ("src/a.ts", "const A = FIFO", "const A = 1"),
            ("src/b.ts", "new file", ""),
            ("src/d.ts", "moved", ""),
        ]
        .into_iter()
        .map(|(a, b, c)| (a.to_owned(), b.to_owned(), c.to_owned()))
        .collect();
        assert_eq!(got, want);
    }
}
