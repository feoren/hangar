//! Which sessions' agents ended their turn and wait at their prompt, as the notice hooks of
//! ADR 0016 report it (ADR 0014, automatic delivery). Pure: `gate_service.rs` feeds it from the
//! notice routes next to [`crate::permission_wait`] and the window reads the set; nothing here
//! talks to the network or the window.
//!
//! Kept apart from the dialog signal because it means something else and lives differently: a
//! dialog is a short wait with a time limit, while a prompt may wait for hours, so this signal
//! has no time limit and holds until the agent's next turn starts, a dialog appears or the
//! process ends. Only Claude Code sends these hooks; a session without them is never in the set,
//! and the window then decides by its output alone.
//!
//! Why the window needs it: a background sub-agent or task of Claude Code keeps redrawing its
//! progress line while the prompt waits for input, so the output never goes quiet and the
//! window's attention tracker keeps the session "working" (measured 2026-11-29).

use std::collections::BTreeSet;

use crate::gate::{self, NoticeBody};
use crate::session::SessionId;

/// What one notice says about the agent's turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnNotice {
    /// The turn ended (`Stop`, or `StopFailure` on an API error): the prompt waits for the next
    /// one.
    AtPrompt,
    /// A turn runs (`UserPromptSubmit`, a tool about to run or finished), a dialog waits for the
    /// person, the session ended or Hangar just delivered a message there: no message may go in
    /// on its own.
    NotAtPrompt,
}

/// What a notice on the asks route (`asks`) or the clear route means for the agent's turn;
/// `None` changes nothing. A notice counted as a dialog on the asks route
/// ([`gate::notice_counts`]) is never "at prompt", whatever else its body says: holding a
/// message back is the safe direction. On the clear route only the main agent's named events
/// count: a background sub-agent's tool hooks carry `agent_id` and come while the main agent's
/// prompt waits, so they say nothing about its turn. `PreToolUse` counts because a turn may start
/// without `UserPromptSubmit` (a `Stop` hook that blocks, a background task handing back), and
/// its first tool may ask in a dialog an Enter would answer. An answered MCP question, an unknown
/// or a missing event say nothing either.
pub fn turn_notice(body: &NoticeBody, asks: bool) -> Option<TurnNotice> {
    if asks {
        return gate::notice_counts(body, true).then_some(TurnNotice::NotAtPrompt);
    }
    if body.sub_agent {
        return None;
    }
    match body.event.as_deref()? {
        // A turn that ended on an API error sends `StopFailure` instead of `Stop`.
        "Stop" | "StopFailure" => Some(TurnNotice::AtPrompt),
        "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "PostToolUseFailure" | "SessionEnd" => {
            Some(TurnNotice::NotAtPrompt)
        }
        _ => None,
    }
}

/// Sessions whose agent waits at its prompt after a turn.
#[derive(Debug, Default)]
pub struct AgentTurns {
    at_prompt: BTreeSet<SessionId>,
    /// Sessions whose waiting prompt Hangar took for a paste ([`Self::take`]) and that sent no
    /// notice since: their prompt may still come back ([`Self::give_back`]).
    taken: BTreeSet<SessionId>,
}

impl AgentTurns {
    /// Applies one notice of `session`; `true` when the set changed. Whatever it says, a prompt
    /// taken before is no longer Hangar's to give back: the agent has spoken since.
    pub fn apply(&mut self, session: SessionId, notice: TurnNotice) -> bool {
        self.taken.remove(&session);
        match notice {
            TurnNotice::AtPrompt => self.at_prompt.insert(session),
            TurnNotice::NotAtPrompt => self.at_prompt.remove(&session),
        }
    }

    /// Hangar claimed a message to paste with Enter into `session`: its Enter starts a turn whose
    /// `UserPromptSubmit` may come later than the window's next look, so the prompt goes until
    /// the next `Stop`. `true` when the set changed.
    pub fn take(&mut self, session: SessionId) -> bool {
        let taken = self.at_prompt.remove(&session);
        if taken {
            self.taken.insert(session);
        }
        taken
    }

    /// The claimed message was held without its Enter, so no turn started and no `Stop` will
    /// come: the prompt comes back, unless a notice of `session` arrived since the claim (then
    /// that notice says where the agent stands). `true` when the set changed.
    pub fn give_back(&mut self, session: SessionId) -> bool {
        self.taken.remove(&session) && self.at_prompt.insert(session)
    }

    /// The session's process ended; `true` when the set changed.
    pub fn clear(&mut self, session: SessionId) -> bool {
        self.taken.remove(&session);
        self.at_prompt.remove(&session)
    }

    /// The sessions waiting at their prompt, in order.
    pub fn sessions(&self) -> Vec<SessionId> {
        self.at_prompt.iter().copied().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(name: &str) -> NoticeBody {
        NoticeBody {
            event: Some(name.to_owned()),
            ..NoticeBody::default()
        }
    }

    fn notification(kind: &str) -> NoticeBody {
        NoticeBody {
            event: Some("Notification".to_owned()),
            notification_type: Some(kind.to_owned()),
            ..NoticeBody::default()
        }
    }

    fn sub_agent(name: &str) -> NoticeBody {
        NoticeBody {
            sub_agent: true,
            ..event(name)
        }
    }

    #[test]
    fn stop_means_at_prompt_and_a_new_turn_or_the_end_means_not() {
        assert_eq!(
            turn_notice(&event("Stop"), false),
            Some(TurnNotice::AtPrompt)
        );
        for name in [
            "UserPromptSubmit",
            "PreToolUse",
            "PostToolUse",
            "PostToolUseFailure",
            "SessionEnd",
        ] {
            assert_eq!(
                turn_notice(&event(name), false),
                Some(TurnNotice::NotAtPrompt),
                "{name}"
            );
        }
    }

    #[test]
    fn a_turn_that_failed_on_an_api_error_ends_like_stop() {
        // Claude Code sends `StopFailure` instead of `Stop` (measured with 2.1.337,
        // docs/wiki/pages/sources/claude-stopfailure-measurement.md): the prompt waits all the same.
        assert_eq!(
            turn_notice(&event("StopFailure"), false),
            Some(TurnNotice::AtPrompt)
        );
        // A sub-agent's says nothing about the main agent's turn.
        assert_eq!(turn_notice(&sub_agent("StopFailure"), false), None);
    }

    #[test]
    fn a_dialog_on_the_asks_route_is_never_at_prompt() {
        for body in [
            event("PermissionRequest"),
            notification("permission_prompt"),
            notification("elicitation_dialog"),
            // The asks route itself says a dialog appeared, as for the dialog signal.
            event("Stop"),
            NoticeBody::default(),
        ] {
            assert_eq!(
                turn_notice(&body, true),
                Some(TurnNotice::NotAtPrompt),
                "{body:?}"
            );
        }
        // An idle notice that reached the asks route is no dialog.
        assert_eq!(turn_notice(&notification("idle_prompt"), true), None);
    }

    #[test]
    fn answered_questions_and_unknown_events_change_nothing() {
        for body in [
            notification("elicitation_response"),
            notification("elicitation_complete"),
            event("SubagentStop"),
            event("Something"),
            NoticeBody::default(),
        ] {
            assert_eq!(turn_notice(&body, false), None, "{body:?}");
        }
    }

    #[test]
    fn a_sub_agents_events_say_nothing_about_the_main_agents_turn() {
        for name in [
            "PreToolUse",
            "PostToolUse",
            "PostToolUseFailure",
            "UserPromptSubmit",
            "Stop",
        ] {
            assert_eq!(turn_notice(&sub_agent(name), false), None, "{name}");
        }
        // A sub-agent's dialog is a dialog in the session all the same.
        assert_eq!(
            turn_notice(&sub_agent("PermissionRequest"), true),
            Some(TurnNotice::NotAtPrompt)
        );
    }

    #[test]
    fn a_taken_prompt_comes_back_only_without_a_notice_since() {
        let mut turns = AgentTurns::default();
        // Nothing waits: nothing to take or give back.
        assert!(!turns.take(2));
        assert!(!turns.give_back(2));
        turns.apply(2, TurnNotice::AtPrompt);
        assert!(turns.take(2));
        assert!(turns.sessions().is_empty());
        assert!(turns.give_back(2));
        assert_eq!(turns.sessions(), [2]);
        // Given back once only.
        assert!(turns.take(2));
        assert!(turns.give_back(2));
        assert!(!turns.give_back(2));
        // A notice after the claim decides, even one that says "at prompt" again.
        assert!(turns.take(2));
        assert!(!turns.apply(2, TurnNotice::NotAtPrompt));
        assert!(!turns.give_back(2));
        assert!(turns.sessions().is_empty());
        turns.apply(2, TurnNotice::AtPrompt);
        assert!(turns.take(2));
        turns.clear(2);
        assert!(!turns.give_back(2));
    }

    #[test]
    fn apply_and_clear_track_each_session() {
        let mut turns = AgentTurns::default();
        assert!(turns.apply(3, TurnNotice::AtPrompt));
        assert!(turns.apply(1, TurnNotice::AtPrompt));
        // A second Stop changes nothing to show.
        assert!(!turns.apply(3, TurnNotice::AtPrompt));
        assert_eq!(turns.sessions(), [1, 3]);
        assert!(turns.apply(1, TurnNotice::NotAtPrompt));
        assert!(!turns.apply(1, TurnNotice::NotAtPrompt));
        assert_eq!(turns.sessions(), [3]);
        assert!(turns.clear(3));
        assert!(!turns.clear(3));
        assert!(turns.sessions().is_empty());
    }
}
