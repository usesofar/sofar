//! What a session's last `SessionStart` injection showed of its record
//! (`core/injected.ts`, quieter-layer 2.2): the decisions, tasks, phases and
//! memories as they stood. On `compact` and `resume` the digest re-injects
//! only what changed against this, plus what must be restated (quieter-layer
//! D2). Derived index, disposable in the safe direction: a lost, corrupt or
//! foreign snapshot means the FULL digest, never a delta against the wrong base.

use std::fs;
use std::path::PathBuf;

use crate::atomic::write_file_atomic;
use crate::fold::InitiativeState;
use crate::json::{self, Json, Object};
use crate::layout::Layout;
use crate::told::safe_session;

const INJECTED_DIR: &str = "injected";
const INJECTED_VERSION: f64 = 1.0;

/// `InjectionSnapshot`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InjectionSnapshot {
    pub slug: String,
    /// Envelope ids of every decision, in log order.
    pub decisions: Vec<String>,
    /// (task id, status) in plan order.
    pub tasks: Vec<(String, String)>,
    /// (phase name, status) in plan order.
    pub phases: Vec<(String, String)>,
    /// How many memories the record held.
    pub memories: usize,
}

fn injected_file(layout: &Layout, session: &str) -> PathBuf {
    layout
        .index_dir()
        .join(INJECTED_DIR)
        .join(format!("{}.json", safe_session(session)))
}

/// `snapshotOf`: the snapshot of `state` an injection leaves behind.
#[must_use]
pub fn snapshot_of(state: &InitiativeState) -> InjectionSnapshot {
    InjectionSnapshot {
        slug: state.slug.clone(),
        decisions: state.decisions.iter().map(|d| d.id.clone()).collect(),
        tasks: state
            .phases
            .iter()
            .flat_map(|p| p.tasks.iter().map(|t| (t.id.clone(), t.status.clone())))
            .collect(),
        phases: state
            .phases
            .iter()
            .map(|p| (p.name.clone(), p.status.clone()))
            .collect(),
        memories: state.memories.len(),
    }
}

fn pairs(v: Option<&Json>) -> Option<Vec<(String, String)>> {
    v?.as_arr()?
        .iter()
        .map(|p| {
            let p = p.as_arr()?;
            if p.len() != 2 {
                return None;
            }
            let a: &str = p[0].as_str()?;
            let b: &str = p[1].as_str()?;
            Some((a.to_owned(), b.to_owned()))
        })
        .collect()
}

/// `readInjected`: the session's last snapshot for `slug`, or None (none,
/// unreadable, another record's).
#[must_use]
pub fn read_injected(layout: &Layout, session: &str, slug: &str) -> Option<InjectionSnapshot> {
    if session == "cli" {
        return None;
    }
    let bytes = fs::read(injected_file(layout, session)).ok()?;
    let Ok(Json::Obj(raw)) = json::parse(&String::from_utf8_lossy(&bytes)) else {
        return None;
    };
    if raw.get("v") != Some(&Json::Num(INJECTED_VERSION))
        || raw.get("slug").and_then(Json::as_str) != Some(slug)
    {
        return None;
    }
    let decisions = raw
        .get("decisions")?
        .as_arr()?
        .iter()
        .map(|d| d.as_str().map(str::to_owned))
        .collect::<Option<Vec<String>>>()?;
    let tasks = pairs(raw.get("tasks"))?;
    let phases = pairs(raw.get("phases"))?;
    let Some(Json::Num(memories)) = raw.get("memories") else {
        return None;
    };
    if !memories.is_finite() || *memories < 0.0 || memories.fract() != 0.0 {
        return None;
    }
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a whole, non-negative count checked above"
    )]
    let memories = *memories as usize;
    Some(InjectionSnapshot {
        slug: slug.to_owned(),
        decisions,
        tasks,
        phases,
        memories,
    })
}

/// `writeInjected`: leave the snapshot of what this injection showed. Silent
/// on failure: the cost is one full digest.
pub fn write_injected(layout: &Layout, session: &str, snapshot: &InjectionSnapshot) {
    if session == "cli" {
        return;
    }
    let Ok(dir) = layout.ensure_index_dir() else {
        return;
    };
    if fs::create_dir_all(dir.join(INJECTED_DIR)).is_err() {
        return;
    }
    let pair =
        |(a, b): &(String, String)| Json::Arr(vec![Json::Str(a.clone()), Json::Str(b.clone())]);
    let mut o = Object::with_capacity(6);
    o.insert("v", Json::Num(INJECTED_VERSION));
    o.insert("slug", Json::Str(snapshot.slug.clone()));
    o.insert(
        "decisions",
        Json::Arr(snapshot.decisions.iter().cloned().map(Json::Str).collect()),
    );
    o.insert(
        "tasks",
        Json::Arr(snapshot.tasks.iter().map(pair).collect()),
    );
    o.insert(
        "phases",
        Json::Arr(snapshot.phases.iter().map(pair).collect()),
    );
    #[allow(clippy::cast_precision_loss, reason = "memory counts are small")]
    o.insert("memories", Json::Num(snapshot.memories as f64));
    let mut text = json::stringify(&Json::Obj(o));
    text.push('\n');
    let _ = write_file_atomic(&injected_file(layout, session), text.as_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_snapshot_round_trips_and_another_record_reads_none() {
        let dir = std::env::temp_dir().join(format!("sofar-injected-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join(".sofar")).unwrap();
        let layout = Layout::new(&dir);
        let snap = InjectionSnapshot {
            slug: "a".into(),
            decisions: vec!["01J".into()],
            tasks: vec![("1.1".into(), "done".into())],
            phases: vec![("P".into(), "active".into())],
            memories: 2,
        };
        write_injected(&layout, "s/1", &snap);
        assert_eq!(read_injected(&layout, "s/1", "a"), Some(snap));
        assert_eq!(read_injected(&layout, "s/1", "b"), None);
        assert_eq!(read_injected(&layout, "cli", "a"), None);
        let _ = fs::remove_dir_all(&dir);
    }
}
