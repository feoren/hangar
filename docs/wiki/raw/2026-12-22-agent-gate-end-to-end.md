# Measurement record: agent gate end to end for eleven more agent CLIs (2026-12-22)

Windows 11, x64. Every run: the real agent program, a scripted model on 127.0.0.1, a redirected
home folder, dummy keys, and Hangar's own parts: the start recipe (`GateService::prepare` with
the catalog entry), the built `hangar gate-hook` in a folder with a space in its name, and the
gate endpoint, served by `src-tauri/tests/gate_e2e.rs`. The session's folder was a linked git
worktree with spaces in its path; a second session held claims on the four test files. The
scripted person denied every path naming `denied` and allowed the others. A run passes when the
denied new file does not exist, the denied existing file is unchanged, and the allowed ones are
written and changed.

| Program | Version | Mode | Result |
| --- | --- | --- | --- |
| Droid | 1.38.1 | `exec --auto medium` | pass (`Create`, `Edit`) |
| Mistral Vibe | 3.2.7 | `-p --auto-approve` | pass (`write_file`, `edit`) |
| Crush | 1.1.0 | `run --quiet` | pass (`write`, `edit`); git status showed the two allowed changes only |
| Qwen Code | 0.30.9 | `--approval-mode yolo` | first run: every HTTP hook answered 403 by the endpoint and every edit went through; pass after the endpoint accepted `sec-fetch-mode: cors`; pass with `NO_PROXY` set by the person |
| Qwen Code | 0.30.9 | answer held 75 s | denied by Hangar after 55 s with its reason |
| Oh My Pi | 19.8.8 | `-p --approval-mode yolo` | pass (`write`, `edit` in the default `sloppy` mode); an `edit` naming no file was blocked |
| Oh My Pi | 19.8.8 | answer held 45 s | the allowed write ran (the 30 s handler limit was raised by the overlay) |
| Gemini CLI | 0.74.1 | `-p --approval-mode yolo` | pass (`write_file`, `replace`); untrusted repository: not offered, nothing written |
| Antigravity CLI | 1.6.1 | `-p --dangerously-skip-permissions` | pass (`write_file`, `edit_file`); the terminal interface was not run |
| Kode | 2.2.1 | terminal interface, `--permission-mode bypassPermissions` | pass (`Write`, `Edit`). Headless `-p` refused every write with its own permission message, with and without the gate |
| Goose | 1.64.0 | `run --text` | pass (`write`, `edit`); `PATH` held no `sh`, Hangar appended Git's `bin` |
| OpenClaw | 2026.12.17 | `tui --local` | pass (`write`, `edit`); without a configuration file the overlay loads and OpenClaw reports that no model is configured |
| Cline CLI | 3.0.77 | one-shot | pass (`editor`); repository not on Cline's trusted list: headless Cline refused to run |
| Cline CLI | 3.0.77 | answer held 125 s | denied by Hangar after 100 s with its reason |

Read in Cline 3.0.77's program text: the trusted folders are
`<CLINE_DATA_DIR or CLINE_DIR/data or ~/.cline/data>/settings/trusted-workspaces.json`,
`{"trustedWorkspaces": [..]}`, compared as resolved lower-case paths, each folder on its own (a
trusted parent does not count).

Not measured: macOS, Linux, real hosted models.

## Rework runs after review (same day)

Same set-up, with the helper and extensions rebuilt after the review findings.

| Program | Case | Result |
| --- | --- | --- |
| All eleven programs | the four edits of the table above, again | pass (Qwen 0.27.2 too) |
| Qwen Code 0.30.9 and 0.27.2 | `notebook_edit`, one denied and one allowed notebook | pass |
| Cline CLI 3.0.77 | `apply_patch` in the terminal interface without `*** Begin Patch`, four calls | pass |
| Cline CLI 3.0.77 | one `apply_patch` over two files, each answer after 70 s | nothing written; the model got Hangar's late reason |
| Mistral Vibe 3.2.7 | ten runs; one run with the helper removed | ten passes; every edit failed |
| Crush 1.1.0 | helper removed; project configuration trying to remove the hook | every edit blocked; the hook stayed |
| Kode 2.2.1 | project hook that allows and `disableAllHooks` | the gate still denied |
| Crush, Gemini CLI, Goose, Cline | Hangar's process killed, then started again | git status empty, leftovers removed |

Headless Cline offers `editor` only; `apply_patch` appears for a GPT model id in the terminal
interface.

## Review runs

Run by the review of the same day.

| Case | Programs | Result |
| --- | --- | --- |
| The four edits in the terminal interface | Droid 1.38.1, Vibe, Crush, Gemini CLI, Goose, Qwen Code 0.30.9 and 0.27.2, Oh My Pi, Cline CLI, Kode, OpenClaw | pass |
| Deny given after 540 s | one-shot: Droid, Vibe, Crush, Gemini CLI, Goose, Oh My Pi; terminal interface: Kode | nothing written |
| The four edits by a sub-agent | terminal interface: Vibe, Droid, Cline CLI; one-shot: Crush, Gemini CLI, Goose, Qwen Code 0.30.9; Oh My Pi in the first measurement | pass |
| The same in Kode | terminal interface | deny held; the allowed write was refused by Kode's own prompt |
