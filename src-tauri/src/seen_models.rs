//! The model each recently opened Claude Code conversation last ran with, for entries written
//! before Hangar kept it (`ClosedSession::seen_model`): read once from the end of the main
//! transcript, the same record the context meter reads ([`crate::context_usage::main_line`]).
//! Only the model id leaves this module, never text of the transcript.

use std::collections::BTreeMap;

use crate::context_usage::{main_line, INITIAL_TAIL};
use crate::main_store::ClosedSession;
use crate::start_model::valid_id;
use crate::subagents::claude::ClaudeSource;
use crate::subagents::tail::Tail;
use crate::subagents::Target;

/// The model of the newest response in the session's main transcript; `None` when there is no
/// such transcript, no response in its last [`INITIAL_TAIL`] bytes or the id is not one Hangar
/// passes on.
pub fn seen_model(target: &Target) -> Option<String> {
    let path = ClaudeSource::new(target, false).main_transcript()?;
    let lines = Tail::with_initial(INITIAL_TAIL).read_new(&path).ok()?;
    let model = lines
        .iter()
        .filter_map(|line| main_line(line))
        .filter_map(|record| record.response)
        .next_back()?
        .model?;
    valid_id(&model).then_some(model)
}

/// Conversation id to model for the entries that have a conversation but no seen model yet.
/// `target_of` gives the transcript target of an entry's program and folder, `None` for a program
/// that keeps no Claude Code transcripts.
pub fn missing_models(
    entries: &[ClosedSession],
    target_of: impl Fn(&ClosedSession, &str) -> Option<Target>,
) -> BTreeMap<String, String> {
    entries
        .iter()
        .filter(|entry| entry.seen_model.is_none())
        .filter_map(|entry| {
            let id = entry.cli_session_id.as_deref()?;
            let model = seen_model(&target_of(entry, id)?)?;
            Some((id.to_owned(), model))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::subagents::claude::{encode_project, CONFIG_DIR_VAR};
    use crate::subagents::SubAgentKind;
    use crate::test_support::TempDir;

    const SESSION: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

    fn target(dir: &TempDir, session: &str) -> Target {
        Target {
            kind: SubAgentKind::Claude,
            session: session.into(),
            cwd: dir.path().join("work space"),
            env: [(
                CONFIG_DIR_VAR.to_owned(),
                dir.path().join("config").display().to_string(),
            )]
            .into(),
            home: dir.path().join("home"),
        }
    }

    fn write_transcript(dir: &TempDir, session: &str, models: &[&str]) {
        let project = dir
            .path()
            .join("config")
            .join("projects")
            .join(encode_project(&dir.path().join("work space")));
        fs::create_dir_all(&project).unwrap();
        let lines: String = models
            .iter()
            .map(|model| {
                format!(
                    "{{\"isSidechain\":false,\"type\":\"assistant\",\"message\":{{\"id\":\"m\",\"model\":\"{model}\",\"content\":[],\"usage\":{{\"input_tokens\":3,\"output_tokens\":4}}}}}}\n"
                )
            })
            .collect();
        fs::write(project.join(format!("{session}.jsonl")), lines).unwrap();
    }

    fn entry(session: Option<&str>) -> ClosedSession {
        ClosedSession {
            profile_id: "claude".into(),
            cwd: "C:\\work".into(),
            title: "Claude Code".into(),
            color: None,
            emoji: None,
            icon: None,
            cli_session_id: session.map(str::to_owned),
            closed_at: 1,
            model: None,
            seen_model: None,
        }
    }

    #[test]
    fn the_newest_response_names_the_model() {
        let dir = TempDir::new("seen-models-newest");
        write_transcript(&dir, SESSION, &["claude-opus-5-5", "claude-sonnet-5-5"]);
        assert_eq!(
            seen_model(&target(&dir, SESSION)).as_deref(),
            Some("claude-sonnet-5-5")
        );
    }

    #[test]
    fn a_missing_transcript_or_an_odd_id_gives_nothing() {
        let dir = TempDir::new("seen-models-nothing");
        assert_eq!(seen_model(&target(&dir, SESSION)), None);
        write_transcript(&dir, SESSION, &["bad model"]);
        assert_eq!(seen_model(&target(&dir, SESSION)), None);
        // A conversation that has a file but no response yet.
        let other = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
        write_transcript(&dir, other, &[]);
        assert_eq!(seen_model(&target(&dir, other)), None);
    }

    #[test]
    fn only_entries_with_a_conversation_and_a_claude_target_and_no_model_are_filled() {
        let dir = TempDir::new("seen-models-fill");
        write_transcript(&dir, SESSION, &["claude-opus-5-5"]);
        let mut known = entry(Some(SESSION));
        known.seen_model = Some("claude-haiku-4-5".into());
        let mut other_program = entry(Some(SESSION));
        other_program.profile_id = "codex".into();
        let entries = [entry(Some(SESSION)), entry(None), known, other_program];
        let found = missing_models(&entries, |entry, id| {
            (entry.profile_id == "claude").then(|| target(&dir, id))
        });
        assert_eq!(found.len(), 1);
        assert_eq!(found[SESSION], "claude-opus-5-5");
    }
}
