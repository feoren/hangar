//! Every Tauri command needs three entries: in build.rs (generates the permission), in
//! capabilities/default.json (grants it) and in lib.rs (generate_handler). If one is missing, the
//! call only fails at runtime in the window; this test catches that beforehand.

use std::path::Path;

fn read(relative: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn build_commands() -> Vec<String> {
    let build = read("build.rs");
    let start = build
        .find("const COMMANDS")
        .expect("COMMANDS missing from build.rs");
    let list = &build[start..build[start..].find("];").unwrap() + start];
    list.lines()
        .filter_map(|line| line.trim().strip_prefix('"'))
        .filter_map(|rest| rest.strip_suffix("\","))
        .map(str::to_owned)
        .collect()
}

/// Commands granted to the side panel window and to no other window.
const PANEL_WINDOW_ONLY: &[&str] = &[
    "panel_to_main",
    "set_panel_on_top",
    "close_panel_window",
    "destroy_panel_window",
];
/// Commands granted to the file viewer windows and to no other window.
const FILE_VIEWER_ONLY: &[&str] = &[
    "file_viewer_content",
    "file_viewer_stamp",
    "file_viewer_diff",
    "file_viewer_open_link",
];

/// Tauri hands an event sent with `emit_to` to one window also to listeners of other webviews
/// that listen to any target (the panel may listen). The account and team signals therefore
/// carry no payload; the main window fetches the state with commands only it may call.
#[test]
fn account_and_team_signals_carry_no_payload() {
    let lib = read("src/lib.rs");
    for event in ["account::EVENT", "team::EVENT"] {
        let emits: Vec<&str> = lib
            .match_indices(event)
            .map(|(at, _)| {
                let end = lib[at..].find(')').map_or(lib.len(), |e| at + e);
                &lib[at..end]
            })
            .collect();
        assert!(!emits.is_empty(), "{event} is never emitted");
        for emit in emits {
            assert_eq!(
                emit,
                format!("{event}, ("),
                "{event} carries a payload: {emit}"
            );
        }
    }
    for path in ["capabilities/panel.json", "capabilities/file-viewer.json"] {
        let capability = read(path);
        for command in ["allow-team-snapshot", "allow-account-status"] {
            assert!(!capability.contains(command), "{path} grants {command}");
        }
    }
}

#[test]
fn commands_are_registered_allowed_and_wired() {
    let commands = build_commands();
    assert!(
        commands.len() >= 20,
        "COMMANDS not recognized: {commands:?}"
    );
    let capabilities: serde_json::Value =
        serde_json::from_str(&read("capabilities/default.json")).unwrap();
    let permissions: Vec<&str> = capabilities["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| p.as_str())
        .collect();
    let lib = read("src/lib.rs");
    for command in &commands {
        let permission = format!("allow-{}", command.replace('_', "-"));
        // Commands only the panel window or a file viewer calls are checked in
        // panel_window_capability_is_narrow and file_viewer_capability_is_narrow.
        if PANEL_WINDOW_ONLY.contains(&command.as_str())
            || FILE_VIEWER_ONLY.contains(&command.as_str())
        {
            assert!(
                !permissions.contains(&permission.as_str()),
                "{permission} belongs to another window only"
            );
        } else {
            assert!(
                permissions.contains(&permission.as_str()),
                "{permission} missing from capabilities/default.json"
            );
        }
        assert!(
            lib.contains(&format!("commands::{command},")),
            "{command} missing from generate_handler (lib.rs)"
        );
    }
    // Local claims: the main window turns them on and reads them; the panel window never does
    // (the main window pushes what the panel shows, panel_window_capability_is_narrow).
    // The agent gate likewise: only the main window answers held edits.
    for command in [
        "configure_claims",
        "claims_snapshot",
        "configure_gate",
        "gate_snapshot",
        "answer_gate",
        "gate_rules",
        "delete_gate_rule",
        "permission_waiting",
        "permission_answered",
        "turn_failures",
        "dismiss_turn_failure",
    ] {
        assert!(commands.iter().any(|c| c == command), "{command} missing");
    }
    // The Hangar account: only the main window signs in, lists projects and opens account
    // pages; the panel window never holds these permissions.
    let panel: serde_json::Value = serde_json::from_str(&read("capabilities/panel.json")).unwrap();
    let panel_text = panel["permissions"].to_string();
    for command in [
        "account_status",
        "account_sign_in",
        "account_cancel_sign_in",
        "account_sign_out",
        "account_projects",
        "account_set_base_url",
        "account_open",
        "account_check_server",
        // Opening a dev server address in the browser is the main window's.
        "open_local_url",
        // Paths and addresses clicked in the terminal name any local path: main window only.
        "stat_paths",
        "open_path",
        "open_web_url",
        // The team connection: sharing a project and confirming devices is the main window's.
        "team_status",
        "team_enable",
        "team_disable",
        "team_pending_confirmations",
        "team_confirm",
        "team_reject",
        // The activity calendar runs git in folders the window names: main window only.
        "git_activity",
        // The second brain lists a whole project and reads its notes: main window only.
        "project_brain",
        // Session resources and push to the phone: the push settings hold keychain secrets
        // and send to the network, so only the main window reaches them.
        "session_resources",
        "push_settings",
        "push_save",
        "push_test",
        "push_session",
        // The panel and file viewer windows share the main window's localStorage; what they
        // must not change or read lives in the backend for the main window alone.
        "security_switches",
        "save_security_switches",
        "load_message_queue",
        "save_message_queue",
        "protected_settings",
        "save_protected_settings",
        "main_prefs",
        "save_main_prefs",
        "load_templates",
        "save_templates",
        // A recently closed session starts a program in a folder on one click.
        "load_recently_closed",
        "save_recently_closed",
        // Reads the model id from the end of the transcripts of the stored entries.
        "recent_seen_models",
        // Partner projects decide which agent a message reaches (ADR 0012).
        "partner_projects",
        "link_partner",
        "unlink_partner",
        "partner_targets",
        "deliver_partner_message",
        "waiting_messages",
        "waiting_message_text",
        "close_waiting_message",
        // Texts Hangar Note sent over Hangar's local channel wait for a click (ADR 0035).
        "note_sends",
        "note_send_text",
        "close_note_send",
        "channel_session_states",
        // A link group's history holds what agents wrote each other (ADR 0014), and who is in a
        // group decides which agent's text reaches which session.
        "link_history",
        "add_to_link_group",
        "merge_link_groups",
        "resume_link_group",
        // Remembered groups name sessions by their workspace key; applying one links agents.
        "link_offers",
        "apply_link_offer",
        "discard_link_offer",
        // Which sessions wait for a dialog (ADR 0016): the main window's alone.
        "permission_waiting",
        "permission_answered",
        // A failed turn's notice holds the server's words.
        "turn_failures",
        "dismiss_turn_failure",
        "set_panel_session",
        "take_update_results",
        "claims_snapshot",
        // Dictation opens the microphone and downloads models: main window only.
        "dictation_status",
        "dictation_start",
        "dictation_stop",
        "dictation_take_text",
        "dictation_install_model",
        "dictation_remove_model",
        // Only the main window restores sessions and tells about a crash before.
        "last_exit_was_clean",
        // The Hangar family in the settings: starting Hangar Drive and opening a product page
        // follow a click in the main window's settings.
        "hangar_drive_can_open",
        "hangar_drive_open",
        "family_open_page",
        // A new note in Hangar Note in a session's folder follows a click in the main window.
        "hangar_note_quick",
        // The text of closed sessions is the person's terminal output (ADR 0034).
        "closed_scrollback_enabled",
        "closed_scrollback_set_enabled",
        "closed_scrollback_save",
        "closed_scrollback_search",
        "closed_scrollback_load",
        "closed_scrollback_clear",
    ] {
        assert!(commands.iter().any(|c| c == command), "{command} missing");
        let permission = format!("allow-{}", command.replace('_', "-"));
        assert!(
            !panel_text.contains(&permission),
            "{permission} must not reach the panel window"
        );
    }
    for command in [
        "save_workspace",
        "load_workspace",
        "save_scrollback",
        "load_scrollback",
        "delete_scrollback",
        "clear_scrollbacks",
    ] {
        assert!(commands.iter().any(|c| c == command), "{command} missing");
    }
}

/// The detached side panel gets exactly what its tabs read (notes, changes, commit history, the
/// session's file tree and opening a viewer) and a few window permissions, nothing else: no
/// sessions, no claims or team commands (the main window pushes them), no profiles, no updates.
/// The other direction: a command wired in `generate_handler` but missing from build.rs has no
/// permission, so no window may call it and the feature is dead in the real app.
#[test]
fn every_wired_command_has_a_permission() {
    let commands = build_commands();
    let lib = read("src/lib.rs");
    let start = lib
        .find("generate_handler![")
        .expect("generate_handler missing from lib.rs");
    let end = start
        + lib[start..]
            .find("])")
            .expect("generate_handler not closed");
    let wired: Vec<&str> = lib[start..end]
        .lines()
        .filter_map(|line| line.trim().strip_prefix("commands::"))
        .filter_map(|rest| rest.strip_suffix(','))
        .collect();
    assert!(
        wired.len() >= 20,
        "generate_handler not recognized: {wired:?}"
    );
    for command in wired {
        assert!(
            commands.iter().any(|known| known == command),
            "{command} is wired in lib.rs but missing from COMMANDS (build.rs)"
        );
    }
}

#[test]
fn panel_window_capability_is_narrow() {
    let commands = build_commands();
    let panel: serde_json::Value = serde_json::from_str(&read("capabilities/panel.json")).unwrap();
    assert_eq!(panel["windows"], serde_json::json!(["panel"]));
    let mut permissions: Vec<&str> = panel["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| p.as_str())
        .collect();
    permissions.sort_unstable();
    let mut expected = vec![
        // Listening only: emitting would let the panel window fake events of the main window,
        // such as `tray-quit`. Messages go through `panel_to_main`.
        "core:event:allow-listen",
        "core:event:allow-unlisten",
        "clipboard-manager:allow-write-text",
        "allow-list-note-folders",
        "allow-list-notes",
        "allow-read-note",
        "allow-write-note",
        // Logs only a fixed reason when a note's text could not be saved (ADR 0025).
        "allow-note-save-given-up",
        "allow-create-note",
        "allow-rename-note",
        "allow-delete-note",
        "allow-reorder-notes",
        "allow-reveal-notes-folder",
        "allow-search-notes",
        "allow-list-trash",
        "allow-restore-note",
        "allow-export-note",
        "allow-reveal-note",
        "allow-move-note",
        "allow-shared-notes-status",
        "allow-shared-notes-prepare",
        "allow-shared-notes-save-code",
        "allow-shared-notes-enable",
        "allow-shared-notes-unlock",
        // Team vaults (ADR 0006, phase 2): the panel's folder only, like the commands above.
        "allow-shared-notes-team",
        "allow-shared-notes-team-enable",
        "allow-shared-notes-to-team",
        "allow-shared-notes-link",
        "allow-shared-notes-copy-code",
        "allow-shared-notes-cancel",
        // Whether git is installed: the Changes tab shows one hint instead of failed reads.
        "allow-tool-availability",
        "allow-git-diff",
        "allow-git-log",
        "allow-git-commit-diff",
        // The Changes tab works in the panel window too, so it may change the active session's
        // repository: by session ID only (the backend finds the folder), paths checked, discard
        // confirmed in the window. It still cannot start, write to or end a session.
        "allow-git-stage",
        "allow-git-unstage",
        "allow-git-discard",
        "allow-git-commit",
        // The timeline view: list a session's snapshots, one step's changes, and go back to one
        // after the window asked (the backend saves the current state first). Taking a snapshot
        // and deleting them stay with the main window, which sees the attention changes and
        // closes sessions.
        "allow-snapshot-list",
        "allow-snapshot-diff",
        "allow-snapshot-restore",
        "allow-list-session-folder",
        "allow-list-session-paths",
        "allow-reveal-session-folder",
        "allow-open-file-viewer",
        "allow-panel-to-main",
        "allow-set-panel-on-top",
        // Close asks the window's own handler first; destroy ends it once input is saved. Both
        // act on the calling window only, unlike core:window:allow-close and allow-destroy.
        "allow-close-panel-window",
        "allow-destroy-panel-window",
        // The commit history in the panel counts its use for the usage statistics: a fixed
        // feature name, nothing the panel could fill with text.
        "allow-telemetry-count",
        // Hangar Note (ADR 0026): whether it is installed, and opening the private notes of a
        // folder or one note there through its command line, checked arguments only. A new note
        // there in a private folder (ADR 0037), with the same checks.
        "allow-hangar-note-status",
        "allow-hangar-note-open",
        "allow-hangar-note-new",
    ];
    expected.sort_unstable();
    assert_eq!(permissions, expected);
    for permission in &permissions {
        if let Some(rest) = permission.strip_prefix("allow-") {
            let command = rest.replace('-', "_");
            assert!(
                commands.contains(&command),
                "{permission} names no registered command"
            );
        }
    }
    for command in PANEL_WINDOW_ONLY {
        assert!(commands.iter().any(|c| c == command), "{command} missing");
    }
    // The main window opens the panel window only through the backend command, never by
    // creating webviews itself.
    let main: serde_json::Value = serde_json::from_str(&read("capabilities/default.json")).unwrap();
    let main: Vec<&str> = main["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| p.as_str())
        .collect();
    assert!(main.contains(&"allow-open-panel-window"));
    for forbidden in [
        "core:webview:allow-create-webview-window",
        "core:webview:allow-create-webview",
        "core:window:allow-create",
    ] {
        assert!(!main.contains(&forbidden), "{forbidden} in default.json");
    }
    // The old notes window is gone: one detached window type only.
    assert!(!Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("capabilities/notes.json")
        .exists());
}

/// The window plugin's commands take a window label and act on whichever window it names: a
/// panel or viewer holding `core:window:allow-close` could close the main window, one holding
/// `allow-set-focus` could pull it to the front at will. Only the trusted main window holds such
/// permissions; the panel closes itself through its own commands.
#[test]
fn no_window_permissions_outside_the_main_window() {
    for path in ["capabilities/panel.json", "capabilities/file-viewer.json"] {
        let capability: serde_json::Value = serde_json::from_str(&read(path)).unwrap();
        for permission in capability["permissions"].as_array().unwrap() {
            let permission = permission.as_str().unwrap_or_default();
            for forbidden in ["core:window:", "core:webview:", "core:app:", "core:default"] {
                assert!(
                    !permission.starts_with(forbidden),
                    "{path} grants {permission}"
                );
            }
        }
    }
}

/// The body of `pub fn <name>(` (sync or async) up to the next command attribute.
fn command_body<'a>(source: &'a str, name: &str) -> &'a str {
    let start = source
        .find(&format!("pub fn {name}("))
        .or_else(|| source.find(&format!("pub async fn {name}(")))
        .unwrap_or_else(|| panic!("{name} is not a command"));
    let rest = &source[start..];
    let end = rest[1..]
        .find("#[tauri::command]")
        .map_or(rest.len(), |i| i + 1);
    &rest[..end]
}

/// The panel's own window commands check the caller and act on the calling window only: they
/// take no label and use the window Tauri hands the command.
#[test]
fn panel_window_commands_act_on_the_caller_only() {
    let commands = read("src/commands.rs");
    for name in [
        "close_panel_window",
        "destroy_panel_window",
        "set_panel_on_top",
        "panel_to_main",
    ] {
        let body = command_body(&commands, name);
        assert!(
            body.contains("panel_window::check_sender(window.label())?;"),
            "{name} does not check the caller"
        );
        let signature = &body[..body.find('{').unwrap()];
        assert!(!signature.contains("label"), "{name}: {signature}");
    }
    assert!(command_body(&commands, "close_panel_window").contains("window.close()"));
    assert!(command_body(&commands, "destroy_panel_window").contains("window.destroy()"));
}

/// How the previous run ended is the main window's: the command checks the caller, and both
/// quit hooks remove the marker (the `Exit` event and the resource `cleanup_before_exit` drops).
#[test]
fn the_exit_marker_is_the_main_window_s_and_removed_on_quit() {
    let commands = read("src/commands.rs");
    assert!(
        command_body(&commands, "last_exit_was_clean")
            .contains("main_store::check_main(window.label())?;"),
        "last_exit_was_clean does not check the caller"
    );
    let lib = read("src/lib.rs");
    let exit = &lib[lib.find("if let RunEvent::Exit = event").unwrap()..];
    assert!(
        exit.contains("exit_marker::ExitMarker>>()"),
        "Exit keeps the marker"
    );
    assert!(exit.contains(".disarm()"), "Exit keeps the marker");
    assert!(
        lib.contains(".add(exit_marker::DisarmOnCleanup("),
        "no cleanup hook for quit paths without an Exit event"
    );
    // SIGTERM and SIGHUP quit through `Exit` on Unix instead of killing the process.
    let signals = &lib[lib
        .find("quit_signal::watch(")
        .expect("no quit signal handler")..];
    assert!(
        signals[..200].contains(".exit(0)"),
        "a quit signal does not exit"
    );
}

/// A file viewer window reads the one file the backend bound to it and nothing else: no
/// sessions, no notes, no other files, no events at all (listening would let it read every event
/// the app emits, since a listener for any target receives events meant for the main window).
#[test]
fn file_viewer_capability_is_narrow() {
    let commands = build_commands();
    let viewer: serde_json::Value =
        serde_json::from_str(&read("capabilities/file-viewer.json")).unwrap();
    assert_eq!(viewer["windows"], serde_json::json!(["file-viewer-*"]));
    let mut permissions: Vec<&str> = viewer["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| p.as_str())
        .collect();
    permissions.sort_unstable();
    assert_eq!(
        permissions,
        [
            "allow-file-viewer-content",
            "allow-file-viewer-diff",
            "allow-file-viewer-open-link",
            "allow-file-viewer-stamp",
            "clipboard-manager:allow-write-text",
        ]
    );
    for command in FILE_VIEWER_ONLY {
        assert!(commands.iter().any(|c| c == command), "{command} missing");
    }
    // The main window and the side panel open viewers (both show the Files tab); a viewer never
    // opens another one, and only a viewer reads a viewer's file.
    let main = read("capabilities/default.json");
    assert!(main.contains("\"allow-open-file-viewer\""));
    let panel = read("capabilities/panel.json");
    assert!(panel.contains("\"allow-open-file-viewer\""));
    for command in FILE_VIEWER_ONLY {
        let permission = format!("allow-{}", command.replace('_', "-"));
        assert!(!panel.contains(&permission), "{permission} in panel.json");
    }
}

/// Routing a capture or the daily review to Hangar Note (ADR 0027) is the main window's: the
/// panel never holds the commands, and both check the window and its focus first.
#[test]
fn hangar_note_routing_is_the_main_windows_and_follows_a_click() {
    let commands = read("src/commands.rs");
    for name in ["hangar_note_capture", "hangar_note_create"] {
        assert!(
            command_body(&commands, name).contains("routing_window(&window)?;"),
            "{name} does not check the caller"
        );
    }
    let start = commands
        .find("fn routing_window(")
        .expect("routing_window missing");
    let check = &commands[start..start + commands[start..].find("\n}\n").unwrap()];
    assert!(check.contains("window.label() != panel_window::MAIN_LABEL"));
    assert!(check.contains("window.is_focused()"));
    for path in ["capabilities/panel.json", "capabilities/file-viewer.json"] {
        for permission in ["allow-hangar-note-capture", "allow-hangar-note-create"] {
            assert!(
                !read(path).contains(permission),
                "{path} grants {permission}"
            );
        }
    }
}

/// The Hangar family in the settings and the sidebar's new note in Hangar Note: every command
/// checks that the main window called it, those that open something also that it has the focus,
/// and the page command takes no address.
#[test]
fn family_commands_check_the_main_window() {
    let commands = read("src/commands.rs");
    for name in [
        "hangar_drive_can_open",
        "hangar_drive_open",
        "family_open_page",
        "hangar_note_quick",
    ] {
        let body = command_body(&commands, name);
        assert!(
            body.contains("window.label() != panel_window::MAIN_LABEL"),
            "{name} does not check the caller"
        );
        if name != "hangar_drive_can_open" {
            assert!(
                body.contains("window.is_focused()"),
                "{name} does not check the focus"
            );
        }
    }
    assert!(command_body(&commands, "family_open_page").contains("app: FamilyApp,"));
    assert!(!command_body(&commands, "family_open_page").contains("url: String"));
}

/// Texts Hangar Note sends over Hangar's local channel (ADR 0035) are the main window's alone:
/// every command checks the caller, the cards' signal carries no payload, and the other windows
/// get none of the permissions.
#[test]
fn note_send_commands_check_the_main_window() {
    let commands = read("src/commands.rs");
    for name in [
        "note_sends",
        "note_send_text",
        "close_note_send",
        "channel_session_states",
    ] {
        let body = command_body(&commands, name);
        assert!(
            body.contains("main_store::check_main(window.label())?"),
            "{name} does not check the caller"
        );
        let permission = format!("allow-{}", name.replace('_', "-"));
        for path in ["capabilities/panel.json", "capabilities/file-viewer.json"] {
            assert!(
                !read(path).contains(&permission),
                "{path} grants {permission}"
            );
        }
    }
    let lib = read("src/lib.rs");
    let emits: Vec<&str> = lib
        .match_indices("note_sends::EVENT")
        .map(|(at, _)| {
            let end = lib[at..].find(')').map_or(lib.len(), |e| at + e);
            &lib[at..end]
        })
        .collect();
    assert!(!emits.is_empty(), "note_sends::EVENT is never emitted");
    for emit in emits {
        assert_eq!(emit, "note_sends::EVENT, (", "carries a payload: {emit}");
    }
}

/// Project setup and the project's own HANGAR.md (ADR 0033): the commands that write or allow
/// check the calling window, and the panel and file viewer windows get none of them.
#[test]
fn project_setup_commands_check_the_main_window() {
    let commands = read("src/commands.rs");
    for name in [
        "project_instructions_allow",
        "project_setup_apply",
        "open_project_setup_template",
    ] {
        assert!(
            command_body(&commands, name).contains("check_main(window.label())"),
            "{name} does not check the caller"
        );
    }
    for capability in ["capabilities/panel.json", "capabilities/file-viewer.json"] {
        let text = read(capability);
        for prefix in ["project-setup", "project-instructions"] {
            assert!(!text.contains(prefix), "{capability} grants {prefix}");
        }
    }
    let main = read("capabilities/default.json");
    for permission in [
        "allow-project-setup-status",
        "allow-project-setup-plan",
        "allow-project-setup-apply",
        "allow-project-instructions-review",
        "allow-project-instructions-allow",
        "allow-open-project-setup-template",
    ] {
        assert!(
            main.contains(&format!("\"{permission}\"")),
            "{permission} missing"
        );
    }
}

/// The skills area (ADR 0039): its commands check the calling window and only the main window
/// is granted them.
#[test]
fn skills_commands_check_the_main_window() {
    let commands = read("src/commands.rs");
    for name in [
        "skills_library",
        "set_skills_enabled",
        "save_skill_groups",
        "session_user_commands",
    ] {
        assert!(
            command_body(&commands, name).contains("check_skills_window(window.label())"),
            "{name} does not check the caller"
        );
    }
    for capability in ["capabilities/panel.json", "capabilities/file-viewer.json"] {
        let text = read(capability);
        for prefix in [
            "skills-library",
            "set-skills-enabled",
            "skill-groups",
            "session-user-commands",
        ] {
            assert!(!text.contains(prefix), "{capability} grants {prefix}");
        }
    }
    let main = read("capabilities/default.json");
    for permission in [
        "allow-skills-library",
        "allow-set-skills-enabled",
        "allow-save-skill-groups",
        "allow-session-user-commands",
    ] {
        assert!(
            main.contains(&format!("\"{permission}\"")),
            "{permission} missing"
        );
    }
}

/// The text of closed sessions (ADR 0034): every command goes through the helper that checks
/// the main window, and that helper checks it.
#[test]
fn closed_scrollback_commands_check_the_main_window() {
    let commands = read("src/commands.rs");
    let helper = commands
        .find("async fn closed_blocking<")
        .expect("closed_blocking missing");
    assert!(commands[helper..helper + 600].contains("main_store::check_main(window.label())"));
    for name in [
        "closed_scrollback_enabled",
        "closed_scrollback_set_enabled",
        "closed_scrollback_save",
        "closed_scrollback_search",
        "closed_scrollback_load",
        "closed_scrollback_clear",
    ] {
        assert!(
            command_body(&commands, name).contains("closed_blocking(&window,"),
            "{name} does not check the caller"
        );
    }
}

/// The dialog and prompt notices of ADR 0016 and ADR 0014: a signal without payload, commands
/// that check their caller.
#[test]
fn permission_signal_carries_no_payload_and_its_command_checks_the_window() {
    let lib = read("src/lib.rs");
    let event = "gate_service::PERMISSION_EVENT";
    assert_eq!(lib.matches(event).count(), 1, "{event} emitted elsewhere");
    assert!(
        lib.contains(&format!("emit_to(panel_window::MAIN_LABEL, {event}, ())")),
        "{event} must be emitted without payload"
    );
    let commands = read("src/commands.rs");
    for name in [
        "permission_waiting",
        "permission_answered",
        "agents_at_prompt",
        "turn_failures",
        "dismiss_turn_failure",
    ] {
        assert!(
            command_body(&commands, name).contains("panel_window::check_main(window.label())?;"),
            "{name} does not check the caller"
        );
    }
    for path in ["capabilities/panel.json", "capabilities/file-viewer.json"] {
        for permission in [
            "allow-permission-waiting",
            "allow-permission-answered",
            "allow-agents-at-prompt",
            "allow-turn-failures",
            "allow-dismiss-turn-failure",
        ] {
            assert!(
                !read(path).contains(permission),
                "{path} grants {permission}"
            );
        }
    }
}

/// Like the gate's and the claims': a listener in any window receives events emitted to the main
/// one, and the panel may listen. The dictation state and the dictated text therefore go out as
/// bare signals; the main window reads them through `dictation_status` and `dictation_take_text`.
/// Only the level carries data, a number from 0 to 1 (`Notice::Level(f32)`). Every dictation
/// command checks that the main window called it.
#[test]
fn dictation_signals_carry_no_text_and_commands_check_the_window() {
    let lib = read("src/lib.rs");
    for event in ["dictation::STATUS_EVENT", "dictation::TEXT_EVENT"] {
        assert!(
            lib.contains(&format!("emit_to(main, {event}, ())")),
            "{event} must be emitted without payload"
        );
        assert_eq!(lib.matches(event).count(), 1, "{event} emitted elsewhere");
    }
    assert!(lib.contains("emit_to(main, dictation::LEVEL_EVENT, level)"));
    let service = read("src/dictation/mod.rs");
    assert!(
        service.contains("    Level(f32),"),
        "the level is a number only"
    );
    let commands = read("src/commands.rs");
    for name in [
        "dictation_status",
        "dictation_start",
        "dictation_stop",
        "dictation_take_text",
        "dictation_install_model",
        "dictation_remove_model",
    ] {
        assert!(
            command_body(&commands, name).contains("dictation_main(&window)?;"),
            "{name} does not check the caller"
        );
    }
    assert!(commands.contains("panel_window::check_main(window.label()).map_err("));
    for path in ["capabilities/panel.json", "capabilities/file-viewer.json"] {
        let capability = read(path);
        assert!(
            !capability.contains("allow-dictation-"),
            "{path} grants dictation"
        );
    }
}

/// One target list for every platform (ADR 0013, ADR 0017): the bundler builds only the formats
/// of the platform it runs on, so Windows keeps building the NSIS installer alone, Linux builds
/// the AppImage, a .deb and an .rpm, and macOS the .app (whose archive
/// the updater replaces) and a .dmg. Updater artifacts stay on in the config; release.py and CI
/// turn them off for `tauri build`, and the owner's machine signs afterwards.
#[test]
fn bundle_targets_per_platform() {
    let config: serde_json::Value = serde_json::from_str(&read("tauri.conf.json")).unwrap();
    assert_eq!(
        config["bundle"]["targets"],
        serde_json::json!(["nsis", "appimage", "deb", "rpm", "app", "dmg"])
    );
    assert_eq!(
        config["bundle"]["createUpdaterArtifacts"],
        serde_json::json!(true)
    );
    // The microphone needs ALSA's library; Ubuntu 24.04 renamed its package (time64).
    let depends = config["bundle"]["linux"]["deb"]["depends"]
        .as_array()
        .unwrap();
    assert!(depends.contains(&serde_json::json!("libasound2 | libasound2t64")));
    // Library names instead of package names: Fedora and openSUSE name the packages differently.
    // Tauri adds WebKitGTK, GTK and the tray library the same way.
    let depends = config["bundle"]["linux"]["rpm"]["depends"]
        .as_array()
        .unwrap();
    assert_eq!(depends, &[serde_json::json!("libasound.so.2()(64bit)")]);
    // The password dialog of an update (package_update.rs).
    for format in ["deb", "rpm"] {
        assert_eq!(
            config["bundle"]["linux"][format]["files"]
                ["/usr/share/polkit-1/actions/com.feoren.hangar.policy"],
            serde_json::json!("linux/com.feoren.hangar.policy"),
            "{format}"
        );
    }
}

/// macOS asks for two things before an app with the hardened runtime may open the microphone: the
/// usage text in Info.plist (merged by the Tauri bundler from the file next to tauri.conf.json)
/// and the audio-input entitlement in the signature.
#[test]
fn macos_bundle_may_open_the_microphone() {
    let config: serde_json::Value = serde_json::from_str(&read("tauri.conf.json")).unwrap();
    assert_eq!(
        config["bundle"]["macOS"]["entitlements"],
        serde_json::json!("Entitlements.plist")
    );
    let entitlements = read("Entitlements.plist");
    assert!(entitlements.contains("<key>com.apple.security.device.audio-input</key>\n  <true/>"));
    assert!(read("Info.plist").contains("<key>NSMicrophoneUsageDescription</key>"));
}

/// macOS 13 is the oldest supported macOS (ADR 0017); the bundler writes it as
/// `LSMinimumSystemVersion` and builds against it. Without an Apple Developer ID the bundle is
/// signed ad hoc (`-`): Apple silicon runs no native code without a signature. A real identity
/// comes from `APPLE_SIGNING_IDENTITY`, which the Tauri CLI prefers over this value.
#[test]
fn macos_bundle_targets_macos_13_and_is_signed_ad_hoc() {
    let config: serde_json::Value = serde_json::from_str(&read("tauri.conf.json")).unwrap();
    let macos = &config["bundle"]["macOS"];
    assert_eq!(macos["minimumSystemVersion"], serde_json::json!("13.0"));
    assert_eq!(macos["signingIdentity"], serde_json::json!("-"));
    // The hardened runtime stays at the bundler's default (on), which notarization requires.
    assert!(macos.get("hardenedRuntime").is_none());
    let icons = config["bundle"]["icon"].as_array().unwrap();
    assert!(icons.contains(&serde_json::json!("icons/icon.icns")));
}
