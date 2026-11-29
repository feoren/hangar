---
title: "ADR 0031: Read waiting sessions aloud"
type: decision
status: accepted
superseded_by:
tags: [attention, notifications, speech, accessibility, dictation, webview]
sources: []
created: 2026-11-29
updated: 2026-11-29
---

# ADR 0031: Read waiting sessions aloud

## Context
Hangar already tells the person when a session waits: the sidebar pulse, the taskbar flash, the
chime, the desktop notification and the push ([[0016-permission-notices]] adds the dialogs Claude
Code reports through hooks, the gate adds held edits and commands). All of them need a look at a
screen. With dictation (`src-tauri/src/dictation/`) the person can already answer without the
keyboard; what is missing is hearing *which* session waits and *what* it asks, so Hangar can be
used hands free, for example while reading a diff on another screen.

## Options
1. **Webview speech synthesis (Web Speech API, `speechSynthesis`).** No dependency, the system's
   voices, runs in the frontend where the attention, the reasons and the gate decisions are known.
   Availability differs per webview.
2. **A Rust TTS crate (for example `tts`)** over SAPI, AVSpeechSynthesizer and Speech Dispatcher.
   One more dependency with native parts per platform, a new backend command and a rebuild, for
   what the webview already offers on two of three platforms.
3. **Only a richer chime.** Says nothing about which session or what it asks.

## Decision
Option 1.

- **What is spoken.** A session that waits for an answer: attention state `attention` with the
  reason `quiet` or `bell` ("{name} is waiting for you", or "{name} asks: {question}" when the
  newest screen lines show a question, `promptGuard.ts`), `permission` ("{name} is waiting for your
  approval", or the question on screen), `gate` ("{name} wants to change {file}", "{name} wants to
  run a command: {rule}"). An ended process (`exit`) asks nothing and stays silent. The question
  is cut to 120 characters at a word, the file to its last path segment, and invisible
  characters are dropped (`speakQuestions.ts`).
- **Once per state, no stacking.** `QuestionAnnouncer` keys each waiting session by its state
  (`waiting`, `permission`, `gate:<decision id>`). The same key again stays silent; a session that
  stops waiting is forgotten and stops its own announcement. Every new announcement cancels the
  one still running first, so a new question interrupts the old one. Several new waits in one
  update are one sentence with their count. A wait that began while speaking was not allowed
  (window in front, quiet hours) stays silent later too, like the desktop notification.
- **When.** Only with the master switch of the notifications and the speech switch on, outside
  quiet hours (`quietHours.ts`) and, by default, only while the Hangar window is not watched
  (visible and focused).
- **Naming.** By program and running number ("Claude Code 2"), like the push (`push.rs`); the
  session's name only when the person allows it, since a name may hold the first prompt (the
  same reason as `includeTitle` in `phonePush.ts`).
- **Voice.** The voices of the interface language, the engine's default first; every voice when
  none matches. A stored voice that the engine no longer has falls back to the first voice of the
  language. A preview button speaks a sample.
- **Only offered where it works.** The setting appears only when `speechSynthesis` exists and
  reports at least one voice; Chromium loads voices late, so the list follows `voiceschanged`.
- **Storage.** `speech` lives in localStorage with the per-window settings, not in the backend's
  notice settings (`mainStore.ts`): it only adds a notice on top of the protected ones, so a
  window that rewrote it could at most mute the spoken one, while the pulse, flash, chime and
  desktop notification stay as the backend keeps them. Otherwise a rewrite can turn speaking or
  session names on, which reaches no other window (the main window reads it at its next start)
  and shows in the settings. The other windows can already call `speechSynthesis` themselves and
  the panel knows the session names, so the setting gives a rewriting window nothing new to say
  and nothing to learn, unlike the push, whose names leave the machine (`push.rs`). Placed under Settings > Notifications, in the
  "waiting" group after the chime.

## Consequences
- No new dependency and no backend change; `src/speakQuestions.ts` (pure logic),
  `src/speech.ts` (webview glue), `src/useSpokenQuestions.ts` (main window),
  `src/SpeechSettings.tsx` (settings).
- The question is read in the language the agent wrote it in, with a voice of the interface
  language; an English question with a German voice sounds accented but stays understandable.
- Screen content is read aloud only for the newest lines of a session that is waiting, never
  stored or sent anywhere.

## Evidence
- Tests with a fake `speechSynthesis`: `src/speakQuestions.test.ts` (texts, keys, voices,
  announcer), `src/useSpokenQuestions.test.tsx` (once per state, interrupting, quiet hours,
  window in front, master switch, no API), `src/SpeechSettings.test.tsx` (not offered without the
  API or without voices, appears on `voiceschanged`, voice filter, preview).

> [!question] Unverified
> WebView2 (Windows) offers the system's SAPI and online voices through `speechSynthesis`, and
> `speak()` right after `cancel()` speaks reliably; WKWebView (macOS) offers the system voices.
> WebKitGTK (Linux) builds Web Speech synthesis only with a speech backend (Speech Dispatcher or
> similar) and may report no `speechSynthesis` or no voices at all; Hangar then does not offer the
> setting. Whether WebView2 keeps speaking while the window is minimized or hidden (the main case
> of "only in the background") is not measured either. None of this has been measured in Hangar
> yet; check per platform and file the result as a measurement.
