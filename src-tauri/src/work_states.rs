//! Work states (ADR 0046): a group of sessions remembered as one entry of "Recently opened" with
//! what it takes to open it again as it was: per session the program, folder, title, marker,
//! model and conversation, the order of the tabs, the pane each one sat in and the link group
//! (member names, lead, "Ask before pasting"). Nothing else is kept: no scrollback, no message,
//! no session id, no environment value.
//!
//! The window records and starts them (`workStates.ts`); this module is the file in the local app
//! data folder that only the main window may read and write. An entry starts programs in folders
//! and links agents, so a planted one could do what the person never chose: reading and writing
//! check every rule the window keeps, and a damaged, oversized or invalid file gives no entries.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::main_store::{
    has_control, load, save, valid_folder, valid_id, valid_label, MainStore, MainStoreError,
    MAX_PROFILE_ID_UNITS,
};
use crate::persist::normalize_key;

/// The file in the local app data folder.
pub const WORK_STATES_FILE: &str = "work-states.json";
/// Version of the file; any other is not read.
pub const VERSION: u32 = 1;
/// Entries kept at most, as the window bounds them (`workStates.ts` `AUTO_LIMIT` plus
/// `MANUAL_LIMIT`).
pub const MAX_STATES: usize = 25;
/// Sessions of one entry, like a workspace template's.
pub const MAX_SESSIONS: usize = 16;
/// Characters of a name the person gave.
pub const MAX_NAME_CHARS: usize = 60;
const MAX_CLOSED_AT: u64 = (1 << 53) - 1;
/// Panes of the largest layout.
const MAX_ZONES: usize = 4;
/// The file at its largest: every entry full of sessions with long folders, with room.
const MAX_FILE_BYTES: usize = MAX_STATES * MAX_SESSIONS * 32 * 1024;

/// How an entry came to be: remembered on its own when a link group was closed, or by the person.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    Auto,
    Manual,
}

/// One session of an entry: the fields of a recently opened session, plus its place in the link
/// group.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StateSession {
    pub profile_id: String,
    pub cwd: String,
    pub title: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub emoji: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::persist::lenient_icon"
    )]
    pub icon: Option<String>,
    #[serde(default)]
    pub cli_session_id: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::start_model::lenient_stored"
    )]
    pub model: Option<crate::start_model::StartModel>,
    /// Its name in the link group; only in an entry that links.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member_name: Option<String>,
    /// It leads the link group.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub lead: bool,
}

/// How the panes were arranged: the snap layout and, per pane, the index of the session in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Arrangement {
    /// A snap layout id (`snapLayouts.ts`).
    pub layout: String,
    pub zones: Vec<Option<u8>>,
    /// The pane with the active session.
    pub focus: u8,
}

/// One remembered work state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkState {
    pub id: String,
    /// The name the person gave; without one the window names it after its folders.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub origin: Origin,
    /// When it was remembered, milliseconds since the Unix epoch.
    pub saved_at: u64,
    /// In the order of the tabs.
    pub sessions: Vec<StateSession>,
    /// Its agent sessions form a link group when it opens.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub link: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ask_first: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arrangement: Option<Arrangement>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StatesFile {
    version: u32,
    states: Vec<WorkState>,
}

/// Panes of a snap layout; `None` for an id this version does not know.
fn zone_count(layout: &str) -> Option<usize> {
    match layout {
        "single" => Some(1),
        "pair" | "rows" => Some(2),
        "triple" | "mainStack" => Some(3),
        "quad" => Some(4),
        _ => None,
    }
}

fn invalid(reason: &'static str) -> MainStoreError {
    MainStoreError::InvalidWorkState(reason)
}

fn validate_session(session: &StateSession) -> Result<(), MainStoreError> {
    if session.profile_id.trim().is_empty()
        || has_control(&session.profile_id)
        || session.profile_id.encode_utf16().count() > MAX_PROFILE_ID_UNITS
    {
        return Err(invalid("program"));
    }
    if !valid_folder(&session.cwd) {
        return Err(invalid("folder"));
    }
    if !valid_label(&session.title, crate::manager::MAX_TITLE_CHARS) {
        return Err(invalid("title"));
    }
    if session
        .color
        .as_deref()
        .is_some_and(|color| !crate::persist::is_hex_color(color))
    {
        return Err(invalid("color"));
    }
    if session.emoji.as_deref().is_some_and(|emoji| {
        emoji.is_empty()
            || emoji.len() > crate::persist::MAX_EMOJI_BYTES
            || emoji.chars().any(char::is_control)
    }) {
        return Err(invalid("emoji"));
    }
    if session
        .icon
        .as_deref()
        .is_some_and(|icon| !crate::persist::is_icon_id(icon))
    {
        return Err(invalid("icon"));
    }
    if let Some(id) = &session.cli_session_id {
        if normalize_key(id).ok().as_deref() != Some(id.as_str()) {
            return Err(invalid("conversation id"));
        }
    }
    Ok(())
}

fn validate_links(state: &WorkState) -> Result<(), MainStoreError> {
    let names: Vec<&str> = state
        .sessions
        .iter()
        .filter_map(|session| session.member_name.as_deref())
        .collect();
    for (index, name) in names.iter().enumerate() {
        if !crate::partners::valid_name(name)
            || *name == crate::links::ALL
            || *name == crate::links::LEAD
            || names[..index].contains(name)
        {
            return Err(invalid("member name"));
        }
    }
    if state.sessions.iter().filter(|session| session.lead).count() > 1 {
        return Err(invalid("more than one lead"));
    }
    if (!names.is_empty() || state.ask_first || state.sessions.iter().any(|s| s.lead))
        && !state.link
    {
        return Err(invalid("link group without link"));
    }
    Ok(())
}

fn validate_arrangement(arrangement: &Arrangement, sessions: usize) -> Result<(), MainStoreError> {
    let count = zone_count(&arrangement.layout).ok_or_else(|| invalid("layout"))?;
    if arrangement.zones.len() != count || count > MAX_ZONES {
        return Err(invalid("panes"));
    }
    let mut seen = BTreeSet::new();
    for zone in arrangement.zones.iter().flatten() {
        if usize::from(*zone) >= sessions || !seen.insert(*zone) {
            return Err(invalid("pane session"));
        }
    }
    if usize::from(arrangement.focus) >= count {
        return Err(invalid("focus"));
    }
    Ok(())
}

/// The bounds the window keeps (`parseWorkStates`): not too many entries, ids valid and unique,
/// names as the window cleans them, two to sixteen sessions each checked like a recently opened
/// one (a conversation at most once per entry), link names valid and unique with at most one
/// lead, and an arrangement that names existing sessions in the panes of a known layout.
pub fn validate(states: &[WorkState]) -> Result<(), MainStoreError> {
    if states.len() > MAX_STATES {
        return Err(invalid("too many entries"));
    }
    let mut ids = BTreeSet::new();
    for state in states {
        if !valid_id(&state.id) || !ids.insert(state.id.as_str()) {
            return Err(invalid("id"));
        }
        if state
            .name
            .as_deref()
            .is_some_and(|name| !valid_label(name, MAX_NAME_CHARS))
        {
            return Err(invalid("name"));
        }
        if state.saved_at > MAX_CLOSED_AT {
            return Err(invalid("saved at"));
        }
        if state.sessions.len() < 2 || state.sessions.len() > MAX_SESSIONS {
            return Err(invalid("number of sessions"));
        }
        let mut conversations = BTreeSet::new();
        for session in &state.sessions {
            validate_session(session)?;
            if let Some(id) = &session.cli_session_id {
                if !conversations.insert(id.as_str()) {
                    return Err(invalid("conversation id"));
                }
            }
        }
        validate_links(state)?;
        if let Some(arrangement) = &state.arrangement {
            validate_arrangement(arrangement, state.sessions.len())?;
        }
    }
    Ok(())
}

impl MainStore {
    /// The work states, most recent first. A missing, damaged, oversized or invalid file gives
    /// none, so a planted file starts nothing.
    pub fn load_work_states(&self) -> Vec<WorkState> {
        let path = self.dir().join(WORK_STATES_FILE);
        load::<StatesFile>(&path, MAX_FILE_BYTES)
            .flatten()
            .filter(|file| file.version == VERSION && validate(&file.states).is_ok())
            .map(|file| file.states)
            .unwrap_or_default()
    }

    pub fn save_work_states(&self, states: Vec<WorkState>) -> Result<(), MainStoreError> {
        validate(&states)?;
        save(
            &self.dir().join(WORK_STATES_FILE),
            &StatesFile {
                version: VERSION,
                states,
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn session(folder: &str) -> StateSession {
        StateSession {
            profile_id: "claude".into(),
            cwd: folder.into(),
            title: "Claude Code".into(),
            color: None,
            emoji: None,
            icon: None,
            cli_session_id: None,
            model: None,
            member_name: None,
            lead: false,
        }
    }

    fn state(id: &str) -> WorkState {
        WorkState {
            id: id.into(),
            name: None,
            origin: Origin::Manual,
            saved_at: 1_700_000_000_000,
            sessions: vec![session("/a"), session("/b")],
            link: false,
            ask_first: false,
            arrangement: None,
        }
    }

    fn linked() -> WorkState {
        let mut linked = state("ws-1");
        linked.name = Some("Release".into());
        linked.link = true;
        linked.ask_first = true;
        linked.sessions[0].member_name = Some("boss".into());
        linked.sessions[0].lead = true;
        linked.sessions[0].cli_session_id = Some("0f8fad5b-d9cb-469f-a165-70867728950e".into());
        linked.sessions[1].member_name = Some("web".into());
        linked.arrangement = Some(Arrangement {
            layout: "pair".into(),
            zones: vec![Some(1), Some(0)],
            focus: 1,
        });
        linked
    }

    #[test]
    fn states_round_trip_with_link_and_arrangement() {
        let tmp = TempDir::new("work-states-round-trip");
        let store = MainStore::new(tmp.path().to_owned());
        assert!(store.load_work_states().is_empty());
        let states = vec![linked(), state("ws-2")];
        store.save_work_states(states.clone()).unwrap();
        assert_eq!(store.load_work_states(), states);
        let json = serde_json::to_value(&states[1]).unwrap();
        // Left out where unset, so the file stays small and reads in an older Hangar.
        assert!(json.get("link").is_none() && json.get("arrangement").is_none());
        assert_eq!(json["origin"], "manual");
        store.save_work_states(Vec::new()).unwrap();
        assert!(store.load_work_states().is_empty());
    }

    #[test]
    fn damaged_foreign_and_future_files_give_nothing() {
        let tmp = TempDir::new("work-states-damaged");
        let store = MainStore::new(tmp.path().to_owned());
        let path = tmp.path().join(WORK_STATES_FILE);
        for content in [
            "not json".to_owned(),
            r#"{"version":2,"states":[]}"#.to_owned(),
            r#"{"version":1,"states":[],"extra":1}"#.to_owned(),
            // An entry that breaks a rule takes the whole file, as for the recent sessions.
            serde_json::to_string(&StatesFile {
                version: 1,
                states: vec![WorkState {
                    sessions: vec![session("/a")],
                    ..state("ws-1")
                }],
            })
            .unwrap(),
        ] {
            std::fs::write(&path, content).unwrap();
            assert!(store.load_work_states().is_empty());
        }
        // A file from a newer version with an unknown field per entry is not read either.
        std::fs::write(
            &path,
            r#"{"version":1,"states":[{"id":"a","origin":"auto","savedAt":1,"sessions":[],"x":1}]}"#,
        )
        .unwrap();
        assert!(store.load_work_states().is_empty());
    }

    #[test]
    fn entries_are_checked_like_the_window_checks_them() {
        assert!(validate(&[linked()]).is_ok());
        let mut cases: Vec<(&str, WorkState)> = Vec::new();
        let mut bad = state("ws-1");
        bad.id = "Bad Id".into();
        cases.push(("id", bad));
        let mut bad = state("ws-1");
        bad.name = Some(" ".into());
        cases.push(("blank name", bad));
        let mut bad = state("ws-1");
        bad.name = Some("x".repeat(MAX_NAME_CHARS + 1));
        cases.push(("long name", bad));
        let mut bad = state("ws-1");
        bad.sessions.truncate(1);
        cases.push(("one session", bad));
        let mut bad = state("ws-1");
        bad.sessions = (0..=MAX_SESSIONS)
            .map(|n| session(&format!("/{n}")))
            .collect();
        cases.push(("too many sessions", bad));
        let mut bad = state("ws-1");
        bad.sessions[0].cwd = "/a\nb".into();
        cases.push(("folder", bad));
        let mut bad = state("ws-1");
        bad.sessions[0].profile_id = " ".into();
        cases.push(("program", bad));
        let mut bad = state("ws-1");
        bad.sessions[0].cli_session_id = Some("NOT-A-UUID".into());
        cases.push(("conversation", bad));
        let mut bad = linked();
        bad.sessions[1].cli_session_id = bad.sessions[0].cli_session_id.clone();
        cases.push(("same conversation twice", bad));
        let mut bad = linked();
        bad.sessions[1].member_name = Some("boss".into());
        cases.push(("member name twice", bad));
        let mut bad = linked();
        bad.sessions[0].member_name = Some("all".into());
        cases.push(("reserved member name", bad));
        let mut bad = linked();
        bad.sessions[1].lead = true;
        cases.push(("two leads", bad));
        let mut bad = linked();
        bad.link = false;
        cases.push(("names without a link", bad));
        let mut bad = linked();
        bad.arrangement = Some(Arrangement {
            layout: "diagonal".into(),
            zones: vec![Some(0), Some(1)],
            focus: 0,
        });
        cases.push(("unknown layout", bad));
        let mut bad = linked();
        bad.arrangement = Some(Arrangement {
            layout: "pair".into(),
            zones: vec![Some(0), Some(2)],
            focus: 0,
        });
        cases.push(("pane session out of range", bad));
        let mut bad = linked();
        bad.arrangement = Some(Arrangement {
            layout: "pair".into(),
            zones: vec![Some(0), Some(0)],
            focus: 0,
        });
        cases.push(("one session in two panes", bad));
        let mut bad = linked();
        bad.arrangement = Some(Arrangement {
            layout: "pair".into(),
            zones: vec![Some(0), None],
            focus: 2,
        });
        cases.push(("focus", bad));
        let mut bad = linked();
        bad.arrangement = Some(Arrangement {
            layout: "quad".into(),
            zones: vec![Some(0), Some(1)],
            focus: 0,
        });
        cases.push(("wrong number of panes", bad));
        for (label, bad) in cases {
            assert!(validate(std::slice::from_ref(&bad)).is_err(), "{label}");
        }
        assert!(validate(&[state("ws-1"), state("ws-1")]).is_err());
        let many: Vec<WorkState> = (0..=MAX_STATES)
            .map(|n| state(&format!("ws-{n}")))
            .collect();
        assert!(validate(&many).is_err());
    }

    #[test]
    fn an_unusable_model_or_icon_costs_only_itself() {
        let mut value = serde_json::to_value(state("ws-1")).unwrap();
        value["sessions"][0]["model"] = serde_json::json!({ "source": "nowhere", "id": "x" });
        value["sessions"][0]["icon"] = serde_json::json!("Not An Icon!");
        let back: WorkState = serde_json::from_value(value).unwrap();
        assert!(back.sessions[0].model.is_none() && back.sessions[0].icon.is_none());
        assert!(validate(&[back]).is_ok());
    }
}
