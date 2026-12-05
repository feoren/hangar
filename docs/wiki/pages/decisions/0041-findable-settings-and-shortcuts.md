---
title: "ADR 0041: Findable settings, simple mode and a shortcut overview"
type: decision
status: accepted
superseded_by:
tags: [settings, quick-access, shortcuts, usability, accessibility]
sources: []
created: 2026-12-06
updated: 2026-12-06
---

# ADR 0041: Findable settings, simple mode and a shortcut overview

## Context
Hangar has grown to twelve settings sections with about eighty settings, eighteen app shortcuts
and a quick access (Ctrl+Shift+P) that finds sessions, files and menu commands but only whole
settings sections. The owner wants Hangar to feel simpler: one field for everything, a page with
every shortcut, a search in the settings, and settings that show only the essentials until asked.
Building a second palette or a second settings page would duplicate what exists.

## Options
1. **A separate command palette** beside quick access. Two fields for the same job; rejected.
2. **A separate "Essentials" page** that renders the important settings again. Every essential
   setting would be rendered twice; rejected.
3. **One catalog of the settings, used by the dialog, its search and quick access, and a filter
   in the shared setting rows** (chosen).

## Decision
- **Catalog** (`src/settingsCatalog.ts`): every setting with its section, name, help, keywords and
  the setting it sits under. A row names its entry through a `setting` prop of the settings parts
  (`SettingsParts.tsx`), which writes `data-setting` for jumps. A test checks that every entry
  has its row.
- **Search in the settings** (header field, combobox with listbox): sections by name, settings by
  name or, below those, by help and keywords. Whole words, not scattered letters: a setting's name
  is a short sentence, and letter-in-order matching ("sound" in "Show CPU and GPU") only added
  noise. Enter or a click opens the section, scrolls the row into view, gives it the focus and
  lights it up for 1.8 s (a static mark under reduced motion); collapsed "Advanced" parts open,
  and a row that is not on the page (its switch is off) hands the jump to the setting it sits
  under. The first Escape empties the search, the second closes the dialog.
- **Simple mode** (default on new installs; `showAllSettings` in localStorage, off): only the essential settings
  of the six sections that hold one, with what sits below them and what was jumped to; the tab
  list shows only these sections and the open one. Groups left without a row disappear through a
  `:has()` rule. Sections without an essential setting show whole when opened through quick access
  or the search. "Show all settings" sits below the tab list and as a link at the end of each
  trimmed section. The essential list, with its reasons, is `ESSENTIAL_SETTINGS`: language, keep
  in the notification area, restore sessions, theme, terminal color scheme, text size, highlight
  waiting sessions, desktop notification, sound, the installed and the available programs,
  dictation and its model, Hangar's version with "Check now", automatic updates (15).
- **Quick access** stays the one palette (Ctrl+Shift+P). It also finds every single setting (only
  by searching, labelled "Settings › section") and opens the dialog on it, lists the entries
  chosen lately first (`launcherRecent.ts`, twelve keys in localStorage, five shown, a small bonus
  while searching), and gains "Second Brain" and "Keyboard shortcuts" through the menu entries
  it already turns into commands.
- **Shortcut overview** (`ShortcutsDialog.tsx`): every group of `SHORTCUT_GROUPS` in
  `shortcuts.ts` (a test checks every `AppAction` is listed once), plus the terminal keys, the
  sidebar keys and the dictation key while dictation is on. "?" opens it only outside dialogs,
  terminals and fields (`opensShortcutHelp`), and Help › "Keyboard shortcuts …" and quick access
  open it too. On macOS the keys are written as the Mac's symbols (⌃ ⇧ ⌥ ⌘); Hangar's shortcuts
  use Control there as well (`matchShortcut` rejects Meta), so the overview shows ⌃, not ⌘, and
  ⌘ only for the select click.

## Consequences
- A new setting needs a catalog entry and a `setting` prop on its row, else the test fails; an
  essential one also goes into `ESSENTIAL_SETTINGS`.
- Only new installs start in simple mode. Settings stored by an earlier version (no
  `showAllSettings` yet) keep showing everything: whoever knows the full dialog would otherwise
  find whole sections gone, among them Skills and Providers, which the same release announces.
- The `:has()` rule hides emptied groups; `src/styles.css` already relies on `:has()` in many
  places. Without it an emptied group would show as an empty frame; nothing is lost.
- Keyboard shortcuts stay fixed; the overview only shows them.

> [!question] Unverified
> The WebKitGTK version that first supports `:has()` on Linux was not checked for this decision.

## Evidence
- Tests: `src/settingsCatalog.test.ts` (every entry has its row, simple mode, search),
  `src/SettingsDialog.test.tsx` (filter, switch, search, jump, fallback),
  `src/ShortcutsDialog.test.tsx`, `src/shortcuts.test.ts` (every action listed, "?" rules, key
  names per platform), `src/launcher.test.ts` and `src/launcherRecent.test.ts` (recently used).
- Checked by eye in the README mock (`tools/readme-shots/`) at 1296 px width, 839 and 720 px
  height, dark and light, and at 600 px width (2026-12-06).
