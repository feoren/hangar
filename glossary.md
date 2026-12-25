# Glossary

One English term per German domain term. Code, comments and documentation use these terms only.
UI texts in `src/i18n/` are translated per language and are not bound by this list.

| German                                          | English                           | Note                                                                                                  |
| ----------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Session                                         | session                           | also the German UI term; never „Sitzung“                                                              |
| Agenten-Session (aufrufende)                    | calling agent session             | the agent that launched Hangar's dev instance                                                         |
| Agent, Agenten-CLI                              | agent, agent CLI                  |                                                                                                       |
| Agenten-Katalog, Katalog                        | agent catalog, catalog            | `agent_catalog.toml`                                                                                  |
| Profil, Profildatei                             | profile, profile file             | `profiles.toml`                                                                                       |
| Programm                                        | program                           | terminals and agents together                                                                         |
| Terminal (Shell-Programm)                       | terminal                          |                                                                                                       |
| Arbeitsordner                                   | working folder                    | not "working directory" in prose; `cwd` in code                                                       |
| Arbeitsbereich                                  | workspace                         | `workspace.json`                                                                                      |
| Verlauf, Terminalverlauf                        | scrollback                        |                                                                                                       |
| Fortsetzen                                      | resume                            | `resume_args`                                                                                         |
| Rückfall                                        | fallback                          | `resumeFallback`                                                                                      |
| Absturzmarke                                    | exit marker                       | `running.marker`; left behind, it means the last run did not quit cleanly                             |
| Absturzhinweis                                  | crash notice                      | notice after restoring the sessions of a run that did not quit cleanly                                |
| Unterhaltungs-ID                                | conversation id                   | the agent CLI's own session id, `cliSessionId`                                                        |
| Sub-Agent                                       | sub-agent                         | runs inside the agent's process, no terminal of its own                                               |
| Sub-Agent-Ansicht                               | sub-agent view                    | read-only, `subagents/`                                                                               |
| Textauszug                                      | excerpt                           | a sub-agent's newest text, never stored                                                               |
| Aktivitätsprotokoll                             | activity log                      | console-like log of the focused sub-agent, `LogBatch`, never stored                                   |
| Fokus (Sub-Agent)                               | focus                             | the one sub-agent whose activity log is streamed, `focus_sub_agent`                                   |
| Schließen (fertiger Sub-Agent)                  | dismiss                           | hides a finished sub-agent in the view only; transcripts stay                                         |
| Sub-Agent-Definition                            | sub-agent definition              | Markdown file with a frontmatter in `.claude/agents`; `agent_defs.rs`                                 |
| Sub-Agent-Bibliothek                            | sub-agent library                 | the listed definitions, Settings > Sub-agents; `subAgentLibrary.ts`                                   |
| Skill                                           | skill                             | folder with a `SKILL.md` (Agent Skills standard); Settings > Skills; `skills.rs`                      |
| Skill-Gruppe                                    | skill group                       | the person's own grouping in `skill-groups.json`; `skill_groups.rs`                                   |
| Skill-Schalter                                  | skill switch                      | per program on/off for one skill; `skill_switch` in the catalog, `skill_switch.rs`                    |
| Programm der Definition                         | definition program                | whose definitions: `agent_program`, `DefProgram` (`claude`, `codex`)                                  |
| Standardmodell (Sub-Agenten)                    | default model                     | per program for every session Hangar starts; `agent_models.rs`                                        |
| Denkaufwand                                     | reasoning effort                  | Codex CLI's `model_reasoning_effort`                                                                  |
| Lokaler Server (Modelle)                        | local server                      | Ollama, LM Studio, Llama, Strata, Unsloth or Magnitude, here or remote; `local_llm.rs`, ADR 0022      |
| Llama (llama.app)                               | Llama (llama.app)                 | Llama desktop app of the llama.cpp team, a local server, id `llamaapp`; not a Llama model             |
| Server-Hinweis                                  | server hint                       | shown for an off server: program runs without it, key missing or refused; `local_apps.rs`             |
| Server-Menü                                     | server menu                       | menu of a local server's badge in the top bar: start, models, open app, settings; `local_start.rs`    |
| Schlüssel eines lokalen Servers                 | local server key                  | API key of a local server, in the OS keychain only (`local_<server>`); `local_keys.rs`                |
| Schlüssel-Rückfall                              | key fallback                      | `{key:fallback}` in a catalog env value: the key, or the dummy without one; `start_model.rs`          |
| Modell-Ampel                                    | model fit light                   | three dots next to a local model: green fits the VRAM, yellow needs RAM, red is too big               |
| Grafikspeicher (VRAM)                           | video memory (VRAM)               | dedicated memory of a graphics card, the largest of any adapter; `hardware.rs`                        |
| Serveradresse (lokaler Server)                  | server address                    | `http(s)://host[:port]` set in Settings > Providers, else the default; `local_address.rs`             |
| Cloud-Anbieter, Anbieter (Modelle)              | cloud provider                    | hosted model source with a key, version 1 OpenRouter only; `cloud_models.rs`, ADR 0038                |
| Anbieter-Schlüssel                              | provider key                      | the cloud provider's API key, only in the keychain; never shown to the window                         |
| Modellquelle                                    | model source                      | OpenRouter or a local server; `model_sources.rs`, the Providers table in Settings                     |
| Grund (Modellquelle)                            | source reason                     | fixed category why an agent cannot use a model source: `NoReason`, `model_sources_not`                |
| Testserver (Messung)                            | probe server                      | small local program under `tests/.tmp/` that records how an agent's request arrives                   |
| Top-Modelle, Top 20                             | top models                        | a cloud provider's most used models with tools last week; `cloud_top.rs`, ADR 0038                    |
| Bereitstellen, Kopie (einer Definition)         | provide, copy                     | the user's definitions in another program's format; `agent_provision.rs`                              |
| Markierung (Kopie)                              | marker                            | first line of a copy with source and SHA-256; `codex_agents.rs`                                       |
| Sicherung (ersetzte Datei)                      | backup                            | `<name>.toml.bak`, `.bak.2`: a user's file a copy replaced                                            |
| Figur (Sub-Agent)                               | figure                            | picture of a definition: bundled, own image or initial; `agent_figures.rs`                            |
| Grundfigur                                      | built-in figure                   | bundled figure `src/assets/sub-agents/<id>.webp`, `tools/figures.py`                                  |
| Ruhe-Animation (Figur)                          | idle loop                         | animated WebP of a built-in figure; `figureMotion.ts`, `figureFiles.ts`                               |
| Aussehen der Session (Figur)                    | session look                      | a sub-agent session's figure in place of the program badge; `SessionLook.tsx`                         |
| Crew-Spalte                                     | crew column                       | sub-agents as figures beside the terminal; `CrewColumn.tsx`, `crew.ts`                                |
| Crew-Leiste                                     | crew strip                        | narrow-pane form of the crew column, above the terminal                                               |
| Sockel (Crew)                                   | plinth                            | block under a figure, its color shows the state; `CrewState`                                          |
| Sprechblase (Crew)                              | speech bubble                     | short text of what a figure does; `crewText.ts`                                                       |
| Crew-Größe                                      | crew size                         | figures, cards (default) or rows; setting `crewSize`, `crew.ts`                                       |
| Crew-Karte                                      | crew card                         | compact crew entry: small figure, task, run time, last step; `CrewColumn.tsx`                         |
| Crew-Zeile                                      | crew row                          | one line per sub-agent in the crew column; `crewSize` `rows`                                          |
| Ruhiger Look (Crew)                             | calm look                         | crew without stage and light ring, only a state dot; `crewCalm`, always in calm mode                  |
| Ergebnis-Satz                                   | result sentence                   | first sentence of a finished sub-agent's last text, shown for a minute; `crewText.ts`                 |
| Datei-Chip                                      | file chip                         | file a working sub-agent touched lately, on its crew card; `RecentFiles`                              |
| Hauptagent                                      | main agent                        | the session's own agent, head of the crew's team view                                                 |
| Kontextanzeige                                  | context meter                     | context window use of an agent session on its row, `ContextLine.tsx`                                  |
| Ausgaberate (Token pro Sekunde)                 | output rate                       | output tokens per second of a working Claude Code session; `OutputRate`, `RowSpeed`                   |
| Kostenübersicht                                 | cost overview                     | tokens and estimated cost per session and day, `cost_service.rs`, `CostDialog.tsx`                    |
| Preistabelle                                    | price table                       | dollars per million tokens per model, `model_prices.toml`, user `model-prices.toml`                   |
| Anbieterpreise                                  | provider prices                   | a model's prices from OpenRouter's model list; `cloud_models::remote_prices`                          |
| Nicht gezählt                                   | not counted                       | running programs with unreadable usage, named in the costs dialog; `uncounted`                        |
| Kontoverbrauch                                  | key usage                         | what the OpenRouter key spent, in credits; `provider_usage.rs`, not in a session's cost               |
| Kostenbuch                                      | cost ledger                       | per conversation id and local day, `cost-ledger.json`                                                 |
| Tagesbudget                                     | daily budget                      | dollars per day, one notice per level and day                                                         |
| Vorwarnung (Tagesbudget)                        | early warning                     | notice at a share of the daily budget, level `early`; `budgetEarlyPercent`                            |
| Übergabe (Session)                              | handover                          | new session of another agent in the same folder with a handover text, `handover.ts`                   |
| Partnerprojekt                                  | partner project                   | project linked for cross-project messages, ADR 0012; not a linked repository                          |
| Projektnachricht                                | cross-project message             | text a session sends to a partner project's session, ADR 0012                                         |
| Kurzname (Partnerprojekt)                       | short name                        | `[a-z0-9-]{1,32}` of a partner project, in the header line; `partners.rs`                             |
| Wartende Nachricht                              | waiting message                   | an agent's message until the person pastes or discards it; `partner_inbox.rs`                         |
| Sendeprogramm                                   | send client                       | `hangar-send`, run by agents to send a cross-project message, ADR 0012                                |
| Sende-Token                                     | send token                        | token of scope `Send` on the hook endpoint, in `HANGAR_SEND`                                          |
| Geheimnis-Wächter                               | secret guard                      | ADR 0015; key and token shapes, `secret_scan.rs`, `secretScan.ts`                                     |
| Geheimnis-Art                                   | secret kind                       | `SecretKind`: only the kind is reported, never the matching text                                      |
| Meldender Hook                                  | notice hook                       | ADR 0016; report-only Claude Code hook: a dialog appeared or is gone                                  |
| Melde-Token                                     | notice token                      | token of scope `Notify` on the hook endpoint, in `HANGAR_NOTIFY_TOKEN`                                |
| wartet auf Freigabe                             | waits for approval                | attention reason `permission`, set by the notice hooks                                                |
| Fehlerhinweis (gescheiterter Zug)               | failure notice                    | bar above a session whose last turn ended on an API error (`StopFailure`); `turn_failures.rs`         |
| Partnerliste                                    | partner book                      | the named projects and their pairs, `partner-projects.json`; `PartnerBook`                            |
| Link-Gruppe, in der UI „Verbund“                | link group                        | agent sessions linked to message each other, ADR 0014; `links.rs`; UI never „Gruppe“                  |
| Mitgliedsname                                   | member name                       | `[a-z0-9-]{1,32}` name of a session in its link group, `hangar-send <name>`                           |
| Schleifenbremse                                 | loop brake                        | 3 automatic deliveries per member and minute, then a click; `Brake`, `Limits`                         |
| Zustellbudget                                   | budget (link group)               | 10 automatic deliveries per member until the person acts; `Limits::budget`                            |
| Weitermachen (Bremse)                           | go on (brake)                     | the person releases rate and budget of a link group; `resume_link_group`                              |
| Gemerkte Gruppe                                 | remembered group                  | a link group's composition by workspace key, offered again after a restart                            |
| Angebot (Link-Gruppe)                           | offer (link group)                | a remembered group the person may link again ("Link again?"); `link_offers`                           |
| Arbeitsstand                                    | work state                        | a group of sessions with panes and link group, kept in "Recently opened"; `workStates.ts`, ADR 0046   |
| Einstellungsabgleich                            | settings sync                     | profiles, own sub-agents and portable settings, end-to-end encrypted on the account; ADR 0048         |
| Abgleich-Wiederherstellungscode                 | sync recovery code                | shown once, opens the settings sync on a new device; ADR 0048                                         |
| Abgleich-Code                                   | sync code                         | short form of the sync recovery code, in texts and UI; ADR 0048                                       |
| Galerie                                         | gallery                           | curated community profiles, sub-agents and skills on the website; ADR 0049                            |
| Galerie-Eintrag                                 | gallery entry                     | one shared profile, sub-agent or skill with id and version; ADR 0049                                  |
| Sammelfenster                                   | settle window                     | 3 s an introduction waits so a further join replaces it; `INTRO_SETTLE_MS`                            |
| Leitung (Link-Gruppe)                           | lead                              | member that hands out tasks and collects results; `hangar-send lead`                                  |
| Verlauf (Link-Gruppe)                           | link history                      | last 200 messages of a link group, in memory until it ends; `History`                                 |
| Sammelkarte                                     | message stack                     | 2+ link messages of one row in one line, "Send all"; `linkCards.ts`                                   |
| In Zustellung                                   | on the way                        | link messages that go on their own and have not arrived yet; `pendingByGroup`                         |
| Verbund-Kasten (Sidebar)                        | link box                          | foldable frame around a run of a link group's member rows; `linkBoxes.ts`, `LinkBox`                  |
| Entwurf (Eingabezeile)                          | draft                             | text the person typed or pasted into a session and has not sent; `inputDraft.ts`                      |
| Agenten-Befehl                                  | agent command                     | text the session menu types into a running session, `agent_commands`                                  |
| Kontext komprimieren                            | compact (context)                 | the agent summarizes its conversation (`/compact`), label key `compact`                               |
| Notiz                                           | note                              |                                                                                                       |
| Bereich „Allgemein“                             | General area                      | notes without a folder                                                                                |
| Papierkorb                                      | trash                             |                                                                                                       |
| Aufmerksamkeit, Aufmerksamkeits-Puls            | attention, attention pulse        |                                                                                                       |
| Benachrichtigungen (Einstellungen)              | Notifications (settings section)  | `AttentionSettings.tsx`; section id stays `attention`                                                 |
| wartet (auf dich)                               | waiting (for you)                 |                                                                                                       |
| Aussehen je Status                              | state look                        | color, pulse strength and duration per state, `stateLook.ts`                                          |
| Pause (Session läuft, ruhig)                    | pause                             | UI name of the `idle` state of a running session                                                      |
| Status-Chip                                     | status chip                       | state pill at the end of a session row's title line                                                   |
| Session-Zeile (Anordnung)                       | row layout                        | which elements a session row shows, where and in which form, `rowLayout.ts`                           |
| Vorlage (Session-Zeile)                         | row preset                        | a ready-made row layout to start from, `ROW_PRESETS`                                                  |
| Zeilen je Session (Zeilenzahl)                  | line count, lines per row         | `rowLines.ts`; 4, 3, 2 or 1 lines, one row layout each; the sidebar shows the chosen count            |
| Einzeilig (Session-Zeilen)                      | one line                          | line count 1: every row on one compact line, the other layouts are kept                               |
| fragt (Glocke, BEL)                             | asks (bell)                       | waiting reason after BEL, `AttentionReason`                                                           |
| Hinweiston                                      | chime                             | synthesized two-tone sound, `chime.ts`                                                                |
| Taskleiste blinken                              | taskbar flash                     |                                                                                                       |
| Hintergrund-Session                             | background session                |                                                                                                       |
| Neu bei Hangar                                  | What's New                        | dialog title                                                                                          |
| Einstellungen                                   | Settings                          |                                                                                                       |
| Einstellungskatalog                             | settings catalog                  | `settingsCatalog.ts`; every setting with section, name and help, ADR 0041                             |
| Einfache Ansicht (Einstellungen)                | simple mode                       | only the essential settings; `showAllSettings` off, ADR 0041                                          |
| Wichtigste Einstellungen                        | essential settings                | `ESSENTIAL_SETTINGS`; what simple mode shows                                                          |
| Alle Einstellungen zeigen                       | show all settings                 | the switch below the sections; setting `showAllSettings`                                              |
| Einstellungssuche                               | settings search                   | the field in the Settings header; jumps to a setting and lights it up                                 |
| Bereich (in den Einstellungen)                  | section                           |                                                                                                       |
| Sidebar, Seitenleiste                           | sidebar                           |                                                                                                       |
| Gruppe (Sidebar)                                | group                             | only the sidebar's project and program groups, never a link group                                     |
| Agentengruppe (Sidebar)                         | agent group                       | top-level group of one program's sessions, worktree or not; `agentGroupKey`                           |
| Projektgruppe (Sidebar)                         | project group                     | top-level group of one project folder's sessions; `sessionGroupKey`                                   |
| Gruppierung (Sidebar)                           | session grouping                  | by program or by project; `SessionGrouping`                                                           |
| Trennlinie (ziehbar)                            | splitter                          |                                                                                                       |
| Trennlinie (statisch)                           | divider                           |                                                                                                       |
| Tastenkürzel, Kürzel                            | shortcut                          |                                                                                                       |
| Tastenkürzel-Übersicht                          | shortcut overview                 | `ShortcutsDialog.tsx`; opened by "?" outside terminals and fields, Help menu, quick access            |
| Reihenfolge                                     | order                             |                                                                                                       |
| Sichtbarkeit, ein-/ausblenden                   | visibility, show/hide             |                                                                                                       |
| Platzhalter                                     | placeholder                       |                                                                                                       |
| Klickschutz                                     | click guard                       |                                                                                                       |
| Rückgängig                                      | undo                              |                                                                                                       |
| Gegendruck                                      | backpressure                      |                                                                                                       |
| Bündeln                                         | batching                          |                                                                                                       |
| Prozessbaum                                     | process tree                      |                                                                                                       |
| Starter (`.cmd`-Starter, npm-Shim)              | launcher script, npm shim         |                                                                                                       |
| Programmversion                                 | program version                   |                                                                                                       |
| Versionsquelle                                  | version source                    | `latest`                                                                                              |
| Abfrageordner (Versionsabfrage)                 | probe folder                      | Hangar's own working folder for `--version` calls, `version::probe_folder`                            |
| Ausführungsalias (Store-App)                    | execution alias                   | empty reparse-point file in `WindowsApps`, `exec_alias.rs`                                            |
| Update-Hinweis, Update-Befehl                   | update command                    | field `update_hint` keeps its name                                                                    |
| Programm-Update                                 | program update                    |                                                                                                       |
| Update-Plan                                     | update plan                       | `run`, `copy` or `none`, with `planId`                                                                |
| Weitere Kopie (eines Programms)                 | second copy                       | warning `second-copy`                                                                                 |
| Update-Ergebnis                                 | update outcome                    | event `program-update-result`                                                                         |
| Installationsbefehl                             | install command                   |                                                                                                       |
| Installations-Session                           | install session                   | a visible session of kind `update` that runs the install command (ADR 0045)                           |
| Geführter erster Start                          | guided first start                | `WelcomeDialog`: folder, agent, first session; once on a new installation (ADR 0045)                  |
| Buildnummer                                     | build number                      |                                                                                                       |
| kommende Version                                | upcoming version                  |                                                                                                       |
| Versionsschema                                  | version scheme                    |                                                                                                       |
| Signatur (Updater)                              | updater signature                 | minisign, `.sig`                                                                                      |
| Signatur (Authenticode), Signieren              | code signing                      |                                                                                                       |
| Zeitstempeldienst                               | timestamp server                  |                                                                                                       |
| Installer                                       | installer                         |                                                                                                       |
| Prüfkette                                       | check suite                       | fmt, clippy, tests, lint, build                                                                       |
| Abnahme                                         | acceptance review                 | role `manager`                                                                                        |
| Nacharbeit                                      | rework                            |                                                                                                       |
| Sichtprüfung                                    | visual check                      |                                                                                                       |
| Freigabe                                        | approval                          |                                                                                                       |
| Wiki: Quelle, Synthese, Entscheidung            | source, synthesis, decision (ADR) |                                                                                                       |
| Ingest                                          | ingest                            |                                                                                                       |
| Messung                                         | measurement                       |                                                                                                       |
| Vertrag (Befehls-)                              | contract                          |                                                                                                       |
| Ungeprüft                                       | unverified                        | `[UNVERIFIED]`                                                                                        |
| Wortmarke                                       | wordmark                          |                                                                                                       |
| Gefaltetes H (Logo)                             | folded H                          |                                                                                                       |
| Bereich (Notizen: Arbeitsordner oder Allgemein) | scope                             | `NoteFolder`; the list shows one scope or all (`NotesScope`)                                          |
| Notizbereich                                    | notes panel                       |                                                                                                       |
| Bereichs-Chips                                  | scope chips                       | "This project", "All", "General" above the notes list; `notesScope.ts`                                |
| Seite (Notizen: Privat oder Geteilt)            | notes side                        | `NotesSide`; switch above the notes list, `notesSide.ts`                                              |
| Schnelle Notiz                                  | quick note                        | Ctrl+Shift+N; created once it has content, an empty one is dropped                                    |
| Bereichssperre                                  | scope lock                        | OS file lock on `notes/<scope>/.lock`, shared with Hangar Note; `notes_lock.rs`                       |
| Speicherkoordinator (Notizen)                   | save coordinator                  | one slot per note for unsaved text, retries and copies; `src/noteSaves.ts`                            |
| Notizfassung                                    | note version                      | SHA-256 of a note file's bytes; a save carries the version it read                                    |
| Änderung von außen (Notizen)                    | change made elsewhere             | by Hangar Note or another program; `notes_watch.rs`, conflict in the editor                           |
| Eigenes Notizfenster                            | detached window                   | window label `notes`; `NotesWindow.tsx`, `notesBridge.ts`                                             |
| Rechter Bereich                                 | right panel                       | tabs Notes and Changes; `SidePanel.tsx`                                                               |
| Wartehinweis am Listenrand                      | waiting edge hint                 | "1 waiting" above or below the session list; `waitingHint.ts`                                         |
| Benutzerordner                                  | home folder                       |                                                                                                       |
| Platzhalter-Session                             | placeholder session               |                                                                                                       |
| Update-Punkt                                    | update dot                        |                                                                                                       |
| Trennzeile (Wiederherstellen)                   | divider line                      | marker in restored scrollback                                                                         |
| Kontextmenü                                     | context menu                      |                                                                                                       |
| App-Menü                                        | app menu                          | behind the three-line button; its groups and their entries: `appMenuGroups.ts`                        |
| Session-Menü                                    | session menu                      | right-click on a session, its submenus: `sessionMenu.ts`; not the group "Session" of the app menu     |
| Extras (App-Menü)                               | Tools menu                        | quick access, send to several, quick note, arena, gallery, costs, review, worktree cleanup            |
| Programmauswahl                                 | program picker                    |                                                                                                       |
| Drosselung, gedrosselt                          | throttling, throttled             |                                                                                                       |
| Platz (gemerkte Position einer Session)         | slot                              |                                                                                                       |
| Snap-Layout                                     | snap layout                       | preset arrangement of the panes, `snapLayouts.ts`                                                     |
| Zone (Snap-Layout)                              | zone                              | the area of one pane in a snap layout                                                                 |
| Aufteilung (Snap-Layout)                        | pane ratios                       | splitter positions of a snap layout as fractions, `paneRatios.ts`                                     |
| Layout-Miniatur                                 | layout glyph                      | snap layout in miniature on a sidebar row, `LayoutGlyph.tsx`                                          |
| Layout-Auswahl, Snap-Leiste                     | layout picker, snap bar           | `SnapBar.tsx`                                                                                         |
| Ablagelinie                                     | drop line                         | where a dragged session lands in the sidebar                                                          |
| Ende (Prozess), Beenden (App)                   | exit, quit                        |                                                                                                       |
| Oberfläche                                      | UI                                |                                                                                                       |
| Favorit (Ordner), Lieblingsordner               | favorite folder                   | `folders.ts`                                                                                          |
| Zuletzt genutzte Ordner                         | recent folders                    | at most 8                                                                                             |
| Zuletzt geöffnet                                | recently opened (sessions)        | `recentlyOpened.ts`; started sessions not open now, one click reopens, 10 kept                        |
| Startordner-Menü                                | folder menu                       | "Project folder" menu                                                                                 |
| Startziel                                       | start target                      | where the next session starts, `startTarget.ts`                                                       |
| Laufende Projekte                               | running projects                  | project folders of running sessions, folder menu                                                      |
| Suchleiste, Treffer                             | search bar, match                 | `SearchBar.tsx`                                                                                       |
| Erscheinungsbild                                | appearance                        | the app's full color set: Light, Paper, Fog, Twilight, Dark, Midnight, plus six more; `appearance.ts` |
| Modus (hell, dunkel)                            | mode                              | light or dark, the mark every appearance carries; `data-theme`                                        |
| Akzentfarbe                                     | accent color                      | buttons, focus, selection and links; `accent`                                                         |
| System-Paar                                     | system pair                       | the light and the dark appearance "System" shows                                                      |
| Hoher Kontrast                                  | high contrast                     | the AAA appearance, dark                                                                              |
| Farbschema                                      | color scheme                      | `terminalLook.ts`                                                                                     |
| Erscheinungsbild des Terminals                  | terminal look                     | scheme, font, cursor                                                                                  |
| Ziehen und Ablegen                              | drag and drop                     | files onto a pane                                                                                     |
| Bereich (Terminal-Fläche einer Session)         | pane                              | `TerminalPane.tsx`                                                                                    |
| Maskieren (Pfade für eine Shell)                | quoting                           | `pathQuote.ts`                                                                                        |
| Exportieren (Session)                           | export                            | `sessionExport.ts`                                                                                    |
| Bericht (Session)                               | session report                    | `report/`, the agent's transcript as Markdown, `export_report`                                        |
| Transkript                                      | transcript                        | the agent CLI's own conversation file, not the scrollback                                             |
| Schlüsselbund (des Betriebssystems)             | keychain                          | `secrets.rs`; Credential Manager on Windows                                                           |
| Geheime Variable                                | secret variable                   | `secret_env`; only the name is in the file                                                            |
| Infobereich, Tray-Symbol                        | notification area, tray icon      | `tray.rs`                                                                                             |
| Einzelinstanz (nur ein Hangar je Benutzer)      | single instance                   | `single_instance.rs`; release builds only, debug builds exempt                                        |
| WSL-Distribution                                | WSL distribution                  | `wsl.rs`                                                                                              |
| Geteilte Ansicht                                | split view                        | `split.ts`; one, two side by side or four in a grid                                                   |
| Fokussierter Bereich                            | focused pane                      | the pane with the active session                                                                      |
| Bereichsinhalt                                  | pane content                      | what a split pane shows: a session, the sub-agents or the second brain; `paneContent.ts`              |
| Schnellzugriff                                  | quick access, launcher            | `launcher.ts`; "launcher" in code                                                                     |
| Zuletzt genutzt (Schnellzugriff)                | recently used                     | `launcherRecent.ts`; entries chosen lately, first without a query                                     |
| Suche in allen Sessions                         | search across sessions            | `sessionSearch.ts`; every open terminal, and the closed scrollback                                    |
| Verlauf geschlossener Sessions                  | closed scrollback                 | `closed_scrollback.rs`, ADR 0034; plain text of a closed session, masked, kept 30 days                |
| Nur-Lese-Ansicht (geschlossene Session)         | closed scrollback view            | `ClosedScrollbackView.tsx`; a closed session's text with the hit, "Reopen session"                    |
| Übersicht (alle Sessions als Kacheln)           | overview, tile                    | `overview.ts`; live tiles with the last lines of each session                                         |
| Startansicht                                    | home view                         | house button in the sidebar; sessions put aside (`putAside`), they keep running                       |
| Projekt-Übersicht (Startansicht)                | project overview                  | `ProjectOverview.tsx`; one card per project of the sessions, above the calendar                       |
| Second Brain                                    | second brain                      | `BrainView.tsx`, ADR 0040; the project as a 3D brain in its own view of the body                      |
| Minimap (Second Brain)                          | minimap                           | the second brain's small copy docked in the sidebar above Recently opened                             |
| andocken, lösen (Minimap)                       | dock, undock                      | put the minimap into the sidebar or take it out (`brainDock.ts`)                                      |
| Neuron                                          | neuron                            | a folder, file or note of the second brain                                                            |
| Synapse                                         | synapse                           | a link between two neurons: folder, note link or files changed together                               |
| Impuls                                          | impulse                           | light that runs along a synapse when a neuron fires (`brainPulse.ts`)                                 |
| Kern (einer Session)                            | core                              | a session's glowing point in the second brain's middle                                                |
| Form (Second Brain)                             | shape                             | `brainShape.ts`, ADR 0040; one of fourteen layouts (brain to swarm): where the neurons sit            |
| Körper (einer Form)                             | body                              | `brainMesh.ts`, ADR 0040; the mesh or soft gas that makes a shape of the brain recognizable           |
| Darstellung (Second Brain)                      | drawing                           | `brainDrawing.ts`, ADR 0040; how every shape is drawn: Hologram or Points of light                    |
| Hologramm (Darstellung)                         | hologram                          | the default drawing: a digital model of glass with traced edges (`brainBodies.ts`, value `bodies`)    |
| Lichtpunkte (Darstellung)                       | points of light                   | the drawing of glowing points and fine lines only (`brainPoints.ts`, value `points`)                  |
| Ordnername (Second Brain)                       | folder name                       | `brainLabels.ts`; the quiet name of a top level folder at its place in the big view                   |
| Bonsai (Form)                                   | bonsai                            | `brainBonsai.ts`, value `tree`; folders as branches with flat pads of leaves in a shallow tray        |
| Blattpolster (Bonsai)                           | pad                               | one flat cloud of leaves at the end of a branch; a folder's files lie on it                           |
| Drehung (Second Brain)                          | turning                           | the slow turn on its own, on or off and its speed (`brainSpin`, `brainSpinSpeed`, `BrainSpinControl`) |
| Doppelhelix (Form)                              | double helix                      | the shape that orders files by their last change, old below, new above                                |
| Karte (am Neuron)                               | card                              | `BrainNeuronCard.tsx`, ADR 0040; opens at a clicked neuron or core, with what to do with it           |
| als Kontext weitergeben                         | pass on as context                | type a file's path into a running agent session (`@path`), without Enter                              |
| heute geändert (Second Brain)                   | changed today                     | a file whose time is on the local day; its neuron glows softly (`brainToday.ts`)                      |
| Nebel (Form)                                    | nebula                            | the shape where files changed together pull each other in                                             |
| Stadt (Form)                                    | city                              | folders as quarters on a ground, files as buildings, taller the more active (`brainFormsBuilt.ts`)    |
| Sonnensystem (Form)                             | solar system                      | folders as planets on orbits, the most active inside, files as their moons                            |
| Korallenriff (Form)                             | coral reef                        | folders branch up from a sea floor as corals, files as polyps on the branches                         |
| Myzel (Form)                                    | mycelium                          | a flat, branching network of folders, files at the hyphae's tips                                      |
| Kristall (Form)                                 | crystal                           | folders as columns out of one core, files at the columns' tips                                        |
| Sternbilder (Form)                              | constellations                    | a flat sky; each folder one constellation, its files stars joined by lines                            |
| Atom (Form)                                     | atom                              | the project's own files in the nucleus, the rest on shells by folder depth                            |
| Schwarm (Form)                                  | swarm                             | files as a flock that makes room round a working agent (`dodgeSwarm`)                                 |
| Design (Second Brain)                           | design                            | `brainDesign.ts`, `brainDesigns.ts`; colors, ground and glow, free to combine with any shape          |
| Wärmebild (Design)                              | thermal                           | the design that colors by age: cold is old, hot is changed today (`heatLevels`)                       |
| Verschieben (Second Brain)                      | pan                               | right drag or two fingers move the view's middle, within `PAN_LIMIT` (`panCamera`)                    |
| Zurück (Ansicht, Second Brain)                  | reset view                        | double-click on empty space, Home or 0: first view, no shift (`homeCamera`)                           |
| Projektkarte                                    | project card                      | `projectCards.ts`; a repository with its worktrees, or a plain folder                                 |
| Checkout (einer Projektkarte)                   | checkout                          | a work tree of the project with sessions; `RepoPlace.workTree`                                        |
| Hover-Vorschau (Session)                        | session peek                      | `peek.ts`, `SessionPeek.tsx`; last lines beside a sidebar row while the mouse rests                   |
| Wo war ich? (Rückblick einer Session)           | recap                             | `sessionRecap.ts`; last task, open question, last test run; stored in `workspace.json`                |
| Letzte Aufgabe                                  | last task                         | the recap's last prompt worth showing, cut, hidden when it looks like a secret                        |
| Testlauf                                        | test run                          | `testRuns.ts` `TestRun`; one runner's summary found in the output                                     |
| Test-Ampel                                      | test light                        | green or red dot with the number of failures on the row; row element `tests`                          |
| Vorgemerkte Nachricht                           | queued message                    | `messageQueue.ts`; sent once the session is done, kept while it asks                                  |
| Rückfragen-Schutz                               | question guard                    | `promptGuard.ts`; a question on screen holds the queued message back                                  |
| Limit-Retter                                    | limit rescue                      | notice above a Claude Code session at a high or reached limit, `limitRescue.ts`, ADR 0029             |
| Start beim Limit-Reset                          | start at reset                    | a queued message with a start time (`startAt`), sent at the limit reset plus 2 minutes                |
| Hänger-Hinweis                                  | stall hint                        | `stall.ts`; a working agent shows nothing new for a while, quiet text on its row                      |
| Warte-Hinweis                                   | wait hint                         | `waitHint.ts`; a session waits for you past a threshold, its row says how long                        |
| Ruhezeiten (Hinweise)                           | quiet hours                       | `quietHours.ts`; no flash, chime, desktop notification, push or budget warning                        |
| Textbaustein                                    | snippet                           | `snippets.ts`                                                                                         |
| Textbaustein einfügen (Fenster)                 | snippet picker                    | `SnippetPicker.tsx`, `snippetUse.ts`; all snippets with search and preview                            |
| Variable (Textbaustein)                         | snippet variable                  | `snippetVariables.ts`; `{{file}}` and others, filled per session when sending                         |
| Lücke (Textbaustein)                            | gap                               | `snippetVariables.ts`, `SnippetGapsDialog.tsx`; `{{?Topic}}`, filled by the person before inserting   |
| Workspace-Vorlage                               | workspace template                | `templates.ts`; named set of sessions started together, stored per machine                            |
| Modell-Vorlage (Schnellwahl)                    | model preset                      | `modelPresets.ts`, `modelPresets.json`; one-click model and effort in a program row's flyout          |
| An mehrere senden                               | broadcast                         | `broadcast.ts`                                                                                        |
| Markierung (Session)                            | session marker                    | `marker.ts`; color and emoji                                                                          |
| Linien-Icon (Markierung)                        | marker icon                       | `markerIcons.tsx`; stored as `icon` in `session-marks.json`, besides color and emoji                  |
| Seit deiner Abwesenheit (Satz)                  | away sentence                     | `awaySummary.ts`; one line on a row for what changed while the window was away                        |
| Anheften (Session)                              | pin                               | `pinned`; the session stands at the top of its sidebar group                                          |
| Ruhemodus                                       | calm mode                         | `calm.ts`, setting `calmMode`; only terminal and session list with status stay                        |
| Wartende anzeigen (Knopf)                       | waiting jump                      | `waitingTour.ts`; visits the sessions that wait for an answer, oldest first                           |
| Desktop-Benachrichtigung                        | desktop notification              | `desktopNotify.ts`; `notify_session`                                                                  |
| Ressourcen (Session)                            | resources                         | `resources.rs`; CPU share and resident memory of a session's process tree                             |
| CPU-Grenze (alle Sessions)                      | CPU limit                         | `resource_limits.rs`, `LimitRows.tsx`; hard cap all sessions share, Windows only                      |
| Speicherwarnung (alle Sessions)                 | memory warning                    | `resource_limits.rs`, `MemoryNotice.tsx`; notice above a chosen sum of memory, stops nothing          |
| Ausreißer                                       | outlier                           | a session that keeps 0.9 cores busy for 30 s or holds more than 4 GiB of memory                       |
| Systemleiste                                    | system bar                        | `SystemBar.tsx`, `system_usage.rs`; machine CPU, RAM and GPU above New session                        |
| Energiesparen                                   | power saving                      | `power.ts`, `power.rs`; slower polls and still pulses on battery or with software rendering           |
| Darstellung ohne Grafikchip                     | software rendering                | `graphics.rs`, `renderer.ts`; turns power saving on                                                   |
| Akkubetrieb, Netzbetrieb                        | on battery, on AC                 | `PowerState`; `noBattery` for machines without one                                                    |
| Energiesparmodus (des Systems)                  | battery saver                     | Windows `SystemStatusFlag`; state `saver`                                                             |
| Push aufs Handy                                 | push (to the phone)               | `push.rs`, `phonePush.ts`; ntfy or Pushover, opt-in                                                   |
| Statuszeile (Session)                           | status line                       | `statusLine.ts`; status, folder, branch, run time                                                     |
| Statuszeile von Hangar (im Programm)            | Hangar status line                | drawn by the agent CLI itself; setting `statusLine`, `SessionInfo.statusLine`                         |
| Hangar-Leiste                                   | Hangar bar                        | `HangarBar.tsx`, `hangarBarFacts.ts`; facts above an agent terminal, setting `hangarBar`              |
| Laufzeit (Session)                              | run time                          | since the process started                                                                             |
| Taskleisten-Zähler                              | taskbar badge                     | `taskbarBadge.ts`; overlay icon on Windows                                                            |
| Eigener Worktree (Session)                      | own worktree                      | `worktree.ts`; branch `hangar/<slug>` per session                                                     |
| Issue-Session                                   | issue session                     | session started from a GitHub issue in a worktree `hangar/issue-<n>-…`; `github.rs`, `github.ts`      |
| Issue-Inhalt (im Prompt)                        | issue content                     | the issue's foreign text between `<issue-content>` markers in the first prompt                        |
| Pull-Request-Angebot                            | pull request offer                | an own worktree branch with commits ahead, GitHub ready; `PrOffer`                                    |
| Worktree-Aufräumer                              | worktree cleanup                  | dialog listing Hangar's own worktrees; `worktree_cleanup.rs`, `worktreeCleanup.ts`                    |
| Private Session                                 | private session                   | starts in the folder, no agent gate, never shared; ADR 0008                                           |
| Team-Session                                    | team session                      | own worktree, agent gate, shared with the team; `SessionMode`                                         |
| Art der Session (Privat oder Team)              | session mode                      | `SessionMode`; switch below "Project folder", `startMode.ts`                                          |
| Hook-Format (Agent-Gate)                        | hook format                       | how the gate hands hooks to one program, `HookFormat`                                                 |
| Hook-Helfer (Agent-Gate)                        | gate helper                       | `hangar gate-hook`, `gate_hook.rs`; an agent's command hook                                           |
| Änderungen (Bereich)                            | changes panel                     | `gitDiff.ts`, `ChangesPanel.tsx`; Ctrl+Shift+D                                                        |
| Aktivitätskalender                              | activity calendar                 | the user's own commits of the last year in the empty window; `activity.ts`                            |
| Tagesrückblick                                  | daily review                      | one local day's sessions, times and commits; `daily_review.rs`, ADR 0011                              |
| Tageskarte                                      | today card                        | one calm card for the day: sessions, finished turns, changed files, cost; `TodayCard.tsx`             |
| Zug (erledigter)                                | turn (finished)                   | one working phase of an agent that ended; `turnCount` of the daily review                             |
| Kostenhinweis je Session                        | cost limit per session            | `sessionCostLimit`; a quiet mark on the row, never an interruption                                    |
| Zeitleisten-Schieber                            | timeline slider                   | picks one step of the timeline before the list of all steps; `TimelineView.tsx`                       |
| Morgenzusammenfassung                           | morning summary                   | yesterday's short review on the first start or focus of a day; `morningReview.ts`                     |
| Arbeitsprotokoll                                | work log                          | JSON Lines per UTC day under `activity/`, `work_log.rs`; not the activity log                         |
| Arbeitsphase                                    | working phase                     | one stretch of the state "working", logged when it ends                                               |
| Aktive Zeit                                     | active time                       | the union of the working phases; parallel sessions count once                                         |
| Commit-Verlauf (Änderungen)                     | commit history                    | `gitHistory.ts`, `CommitHistory.tsx`; "Commits" view of the changes panel                             |
| Zeitleiste (Änderungen)                         | timeline                          | `timeline.ts`, `TimelineView.tsx`; "Timeline" view of the changes panel                               |
| Zwischenstand, Schnappschuss                    | snapshot                          | silent commit of the work tree after an agent step; side repository                                   |
| Auf diesen Stand zurück                         | go back (restore)                 | work tree to a snapshot, the current state saved first; `snapshot_restore`                            |
| Stagen, Unstagen                                | stage, unstage                    | a file into or out of the index; stage box per file, `git_stage`, `git_unstage`                       |
| Konflikt (Merge)                                | merge conflict                    | unmerged file (UU, AA, DD, AU, UA, DU, UD); "Stage all" skips it; `isConflict`                        |
| Verwerfen (Änderungen einer Datei)              | discard                           | back to HEAD, an untracked file is deleted; asks first; `git_discard`                                 |
| Commit-Feld                                     | commit box                        | message and commit button above the uncommitted changes; `CommitBox.tsx`                              |
| Letzter Prompt (Leiste)                         | last prompt bar                   | the user's last prompt above an agent's terminal; click jumps there; `lastPrompt.ts`                  |
| Zeilenkommentar (Diff)                          | line comment                      | `@path:line: text` from a diff line into the agent's prompt; `lineComment`                            |
| Fertig-Hinweis                                  | done notice                       | changed files after an agent session stops working; `doneNotice.ts`                                   |
| Dev-Server (lokal)                              | dev server                        | local address found in a session's output; `devServer.ts`, globe on the row                           |
| Upstream (Branch)                               | upstream                          | the branch's tracking branch, e.g. `origin/main`                                                      |
| Nicht gepusht                                   | unpushed                          | on HEAD but not on the upstream; `CommitSummary.pushed`                                               |
| Anspruch (geänderte Datei einer Session)        | claim                             | `claims.rs`; path, kind of change, line ranges on the base side, area                                 |
| Überschneidung                                  | overlap                           | `OverlapLevel`: same area, same file, overlapping lines                                               |
| Basis-Commit                                    | base commit                       | HEAD of the session's worktree; lines are compared on this side                                       |
| Bereich (Claims: erster Ordner eines Pfads)     | area                              | `Claim.area`; configurable per repository later                                                       |
| Geteilter Ordner                                | shared folder                     | several sessions in one folder share its changes                                                      |
| Sperre vor dem Bearbeiten                       | gate                              | `gate.ts`; holds an agent's edit of a file another session is changing                                |
| Offene Entscheidung                             | pending decision                  | `PendingDecision`; allow once, allow for this file or deny                                            |
| Gemerkte Antwort (Gate-Regel)                   | gate rule                         | `gate_rules.rs`; always or never, for a file or folder of one project                                 |
| Automatisch beantwortet (Gate-Protokoll)        | rule log                          | `RuleAnswer`; the last edits a gate rule answered, newest first                                       |
| Schutz vor gefährlichen Befehlen                | command guard                     | `command_guard.rs`; asks before a team session's agent runs a matching command                        |
| Befehlsregel                                    | guard rule                        | one `[[rule]]` of `command-guard.toml`: id, description, matcher                                      |
| Eingebaute Befehlsregel                         | built-in rule                     | `hangar-*` rule not in the file: too complex, stdin, too long, Hangar's settings                      |
| Gemerkte Antwort (Befehlsregel)                 | command rule                      | a gate rule with scope `command` for one guard rule in one project                                    |
| Grund (nicht teamfähig)                         | team block                        | `TeamBlock`; why a program cannot be a team session on this machine                                   |
| Reservierung (Aufgabe)                          | reservation                       | `reservation.rs` (protocol crate); first wins, expires when idle; UI: take a task                     |
| Freigabe-Anfrage                                | release request                   | asks the holder of a reservation to hand the task over                                                |
| Halter (einer Reservierung)                     | holder                            | member and device holding a reservation                                                               |
| Schlüssel-Hash                                  | keyed hash                        | HMAC-SHA256 under the team's matching key; compared by equality only                                  |
| Abgleichschlüssel                               | matching key                      | `MatchKey`, derived per epoch from the team key                                                       |
| Epoche (Teamschlüssel)                          | epoch                             | generation of the team key; new on every leave                                                        |
| Chiffrat                                        | ciphertext                        | opaque encrypted bytes, base64url; format in step E                                                   |
| Ereignisprotokoll, Sequenznummer                | event log, sequence number        | per team; replay window, `resync_required`                                                            |
| Operations-ID                                   | op id                             | per client intent; a retry carries the same one                                                       |
| Protokoll-Crate                                 | protocol crate                    | `crates/hangar-team-protocol`                                                                         |
| Programm-Editor                                 | profile editor                    | `ProfileEditor.tsx`; Settings, Programs                                                               |
| Anpassen (eingebauter Eintrag)                  | customize                         | saving a catalog or WSL entry as the user's own profile                                               |
| Konto (Hangar-Konto)                            | account                           | `account.rs`; optional, Hangar works without it                                                       |
| Anmeldung (Konto)                               | sign-in                           | OAuth device flow; the refresh token lives only in the keychain                                       |
| Bestätigungscode                                | user code                         | `XXXX-XXXX`, confirmed in the browser                                                                 |
| Serveradresse                                   | server address                    | API base of the official service or a self-hosted server; `BaseUrl`                                   |
| Verbindungstest (eigener Server)                | connection test                   | account API, relay health check, live channel upgrade; `server_check.rs`                              |
| Anleitung zum eigenen Server                    | self-hosting guide                | hangar-server's README, opened as `AccountPage::SelfHostingGuide`                                     |
| Projekt (Team)                                  | project, team                     | a project on the website is a team; `Project`                                                         |
| Platz (Lizenz)                                  | seat                              | counted per account of the project's owner (ADR 0005)                                                 |
| Tarif                                           | plan                              | `Project.plan`, as the server names it                                                                |
| Einladung                                       | invitation                        | sent and accepted on the website                                                                      |
| Teamverbindung                                  | team connection                   | per project, turned on by "Share with team"; `TeamStatus` in `team.ts`                                |
| Sicherheitsnummer                               | safety number                     | 6 groups of 5 digits, compared on both devices before a confirmation                                  |
| Bestätigung (neues Gerät)                       | confirmation                      | an own device or an owner/admin accepts a new device; `PendingConfirmation`                           |
| Anwesenheit (Teamgerät)                         | presence                          | `presence.set`; the device's sessions in linked repositories, sealed                                  |
| Verknüpftes Repository                          | linked repository                 | `LinkedRepo`; only its sessions are shared with a project                                             |
| Teamansicht                                     | Team view                         | `TeamActivityView.tsx`; who is here and what each teammate works on, per shared project               |
| Verwalten (Teamfenster)                         | Manage (Team window)              | sharing, invitations, repositories and devices behind one header button; replaced the People tab      |
| Wartet auf dich (Teamfenster)                   | Waiting for you                   | answers this device owes (release requests, device confirmations), on top of the Team window          |
| Anwesenheitspunkt                               | presence dot                      | one dot on a teammate's avatar, filled here, a ring away; `PersonAvatar`                              |
| Überschneidung mit dem Team                     | teammate overlap                  | `TeammateOverlap`; the relay's `claim.overlap`, refined locally                                       |
| Zustand (Session, fürs Team)                    | session state                     | working, waiting, idle; `SessionState`                                                                |
| Anderes Konto (Teamgerät)                       | other account                     | `otherAccount`; a team device acts only for the account it was bound to                               |
| Abweichende Historie (Teamgerät)                | divergent device                  | `DivergentDevice`; set aside after signing another history                                            |
| Aufgabe (im Team reserviert)                    | task                              | a short title the team reserves; the relay sees only its keyed hash                                   |
| Reservierungsnotiz                              | reservation note                  | sealed title, name, area and session of a reservation, signed by the holder                           |
| Reservierungsversuch                            | attempt                           | `AttemptView`; this device's reservation the relay has not granted (yet)                              |
| Reservierter Bereich                            | reserved area                     | a folder a reservation covers; teammates' agents pause there (gate)                                   |
| Eigene Reservierung (gemerkt)                   | own hold                          | `OwnHold`; this device's reservation in the state file, checked after a snapshot                      |
| Team-Entscheidung                               | team decision                     | a decision and its reason the team shares with every agent; ADR 0021                                  |
| Dateibaum (rechter Bereich)                     | file tree                         | tab `files`; `FilesPanel.tsx`, `fileTree.ts`; folders listed lazily                                   |
| Dateiansicht (Fenster)                          | file viewer                       | read-only window for one file; `FileViewerWindow.tsx`, `file_viewer.rs`                               |
| Dateiansicht-Thema                              | viewer theme                      | colors of the file viewer, dark and light; `viewerThemes.ts`                                          |
| Änderungspfad                                   | change path                       | folders down to each changed file, marked in the tree; `onChangePath`                                 |
| Dateifilter                                     | tree filter                       | field above the file tree; `filterTree`, index from `list_session_paths`                              |
| Erwähnung (@-Pfad)                              | mention                           | `@path ` typed into a terminal by right click or drag; `rowMention`                                   |
| Vorschau (Dateiansicht)                         | preview                           | Markdown rendered or image drawn in the file viewer; `ViewerMode`                                     |
| Vergleich mit dem letzten Commit                | compare with the last commit      | the file's diff against `HEAD` in the file viewer; `file_viewer_diff`                                 |
| Live-Aktualisierung                             | live refresh                      | the file viewer reads its file again when it changed; `pollStamps`                                    |
| Aktivitätskarte                                 | activity map                      | Files tab; rows tinted in heat levels 1 to 4 (`heatLevel`); `fileActivity.ts`                         |
| Änderungsereignis                               | change event                      | a file newly held, or held with other lines; `ActivityEvent`                                          |
| Ereignisprotokoll (Aktivitätskarte)             | event log                         | the activity map's capped change events per project; `EventLog`, `activityStore.ts`                   |
| Projekt (Aktivitätskarte)                       | activity project                  | a repository's main folder with its Hangar worktrees; `projectKeyOf`                                  |
| Zeitraum (Aktivitätskarte)                      | time window                       | last hour, today, 7 days; `HeatWindow`                                                                |
| Abspielen (Aktivitätskarte)                     | replay                            | the time window in `PLAY_STEPS` steps, play and pause                                                 |
| Halter (einer Datei)                            | file holder                       | a teammate session or a worktree of this device changing a file                                       |
| Globale Anweisungen (HANGAR.md)                 | global instructions               | `HANGAR.md` in the config folder; `instructions.rs`, `instruction_args`                               |
| Erster Prompt (beim Start)                      | first prompt                      | user message a fresh start begins with; `StartPrompt`, `prompt_args`                                  |
| Upstream-Prüfung (Worktree)                     | upstream check                    | first prompt of a fresh worktree session; `[start_prompts] worktree`                                  |
| Projekt einrichten                              | project setup                     | writes a project's `HANGAR.md` from a template after a preview; `project_setup.rs`, ADR 0033          |
| Projektanweisungen                              | project instructions              | `HANGAR.md` in a project, handed over after the global one; `instructions::project_file`              |
| Einrichtungsvorlage                             | setup template                    | `project-setup.toml` in the config folder, else the bundled `project_setup.toml`                      |
| Prüfbefehl                                      | check command                     | one command of a project's check suite, found per project kind; `Check`                               |
| Weitergegebener Text (Projektanweisungen)       | allowed text                      | a project `HANGAR.md` text the agents get, by its SHA-256; `project_trust.rs`                         |
| Arena (Agenten-Arena)                           | agent arena, arena                | one task for 2 to 4 agents in worktrees from one commit; `arena.rs`, `arena.ts`                       |
| Teilnehmer (Arena)                              | contestant                        | one agent of an arena with its session and worktree; `Contestant`                                     |
| Übernehmen (Arena)                              | take over                         | the winner's changes into the project folder, uncommitted; `arena_apply`                              |
| Diktieren                                       | dictation                         | hold a key, speak, the text lands in the prompt; `src-tauri/src/dictation/`                           |
| Diktiertaste (gehalten)                         | dictation key                     | Ctrl+Shift+Space, held, not pressed; `KeyHold`, `DICTATION_SHORTCUT`                                  |
| Sprachmodell                                    | speech model                      | a whisper model file, downloaded after consent; `model.rs`                                            |
| Aufnahmeanzeige                                 | recording indicator               | the pill on the pane while the microphone is open; `DictationIndicator.tsx`                           |
| Energieschwelle                                 | energy gate                       | drops silence before recognition; `has_speech`                                                        |
| Erkannter Text (Diktieren)                      | transcript (dictation)            | in memory until taken once; `clean_transcript`, `dictation_take_text`                                 |
| Aufnahmefrist                                   | recording deadline                | a recording without stop ends on its own; `RECORDING_DEADLINE`                                        |
| Vorlesen (wartende Session)                     | read aloud                        | speaks which session waits and what it asks; `speakQuestions.ts`, `speech.ts`, ADR 0031               |
| Login-Shell-PATH                                | login shell PATH                  | PATH of `$SHELL -ilc`, put in front at startup; `login_path.rs`                                       |
| AppImage-Variablen                              | AppImage variables                | what AppRun sets for Hangar, removed for child processes; `appimage_fixes`                            |
| Paket-Update (.deb, .rpm)                       | package update                    | Hangar downloads and checks it, the package manager installs it as root; `package_update.rs`          |
| Update-Weg                                      | update channel                    | who replaces Hangar: plugin, package or managed (a package repository); `UpdateChannel`               |
| Dateimanager                                    | file manager                      | Explorer, Finder or the Linux desktop's file manager; `revealLabelKey`                                |
| Datenfluss (Baumlinien)                         | tree flow                         | optional light on the sidebar tree guides to working sessions; `treeFlow.ts`                          |
| Anonyme Nutzungsstatistik                       | usage statistics                  | opt-in, off by default; `telemetry*.rs`, ADR 0019                                                     |
| Tagesbericht (Nutzungsstatistik)                | daily report                      | one report per UTC day, schema 1; `telemetry::Report`                                                 |
| Programmschlüssel                               | program key                       | allowlisted name of a session's program in a report; `program_key`                                    |
| Hangar Drive                                    | Hangar Drive                      | the separate sync and backup app; a product name, never translated; ADR 0024                          |
| Mit Hangar Drive sichern                        | back up with Hangar Drive         | hands a project folder to Hangar Drive, which asks to confirm; not a `.bak` backup                    |
| Ordnerliste (Hangar Drive)                      | folder list                       | Hangar Drive's public `folders.json`, read only; `hangar_drive.rs`                                    |
| Hangar-Drive-Logo (Sidebar)                     | Hangar Drive logo                 | sidebar mark: logo with "+" backs up, with a check Drive holds it; `drivePlace`                       |
| Hangar Note                                     | Hangar Note                       | the separate notes app; a product name, never translated; ADR 0025, ADR 0026                          |
| Hangar Backup                                   | Hangar Backup                     | the separate backup app (agent plus own server); a product name, never translated; ADR 0026           |
| Installationsdatei                              | install file                      | an app's `install.json`, information only; Hangar Note's read, Hangar's written (ADR 0028)            |
| Lokaler Kanal (Hangar Note)                     | local channel                     | loopback HTTP to Hangar Note, contract 1; `hangar_note_channel.rs`                                    |
| Hangars Kanal                                   | Hangar's channel                  | Hangar's loopback server for Hangar Note (`sessions`, `send`, `events`, `chat/...`); ADR 0035, 0052   |
| KI-Antwort in einer Notiz (Hangar Note)         | AI answer in a note               | one run of `chat/start`: a model writes in a note, without tools; `note_chat.rs`, ADR 0052            |
| Text von Hangar Note (wartende Karte)           | text from Hangar Note             | a `send` waiting below its session; pasted with one click, never with Enter; `note_sends.rs`          |
| Erfassung (Terminalauswahl)                     | capture                           | "Add selection to note": terminal output into a note; ADR 0027                                        |
| Weiterleitung an Hangar Note                    | routing to Hangar Note            | capture and daily review written by Hangar Note; `hangar_note_routing.rs`, ADR 0027                   |
| Eigener Weg (Hangar)                            | own way                           | Hangar writes the note itself, only when nothing reached Hangar Note; ADR 0027                        |
| Vielleicht angekommen                           | maybe delivered                   | sent without a proven answer; only the person may save it in Hangar too; ADR 0027                     |
| Hangar-Note-Logo (Sidebar)                      | Hangar Note logo                  | sidebar button that starts a new note in Hangar Note in the session's folder; `notePlace`             |
| Hangar-Familie                                  | Hangar family                     | Hangar Note, Hangar Drive and Hangar Backup in the settings; the README adds hangar-server            |
| Sync-Wurzel                                     | sync root                         | a folder Hangar Drive syncs, marked by a `.hangar-drive` directory; `sync_root.rs`, ADR 0028          |
| Geschwister-App                                 | sibling app                       | Hangar Note or Hangar Drive as Hangar starts it; `desktop::sibling_app_command`                       |
| Serverbeweis                                    | server proof                      | `X-Channel-Proof`, HMAC over nonce, path, status and body; before the token is sent                   |
| Modell hinzufügen (Hugging Face)                | add model                         | searches GGUF models on Hugging Face, the program installs one; `AddModelDialog.tsx`                  |
| Variante (Quantisierung)                        | variant                           | one quantization of a model repo, files summed, with its fit light; `hf_hub::Variant`                 |
| Empfohlene Variante                             | recommended variant               | largest variant of the best light with at most 6 bits; `hf_hub::rate`                                 |
| Gesperrtes Modell (gated)                       | gated model                       | Hugging Face repo that needs sign-in and consent; shown, never installable from Hangar                |
| Installation (Modell)                           | model installation                | one download by Ollama, LM Studio or Magnitude as a state enum; `model_install.rs`                    |
| Qualitätsstufe (Quantisierung)                  | quality step                      | best, very good, good, small, from a variant's nominal bits; `quantQuality`                           |
| Speicherverteilung                              | memory split                      | bytes of a model in VRAM, RAM and on the drive, estimated or reported; `memorySplit.ts`               |
| Nur was gut läuft                               | runs-well filter                  | holds back models no variant of which runs well here; `modelSearchList.ts`                            |
| Modellfilter                                    | model filter                      | field atop the model flyout from ten models on; `modelMenuRows.ts`                                    |
| Modellgruppe (Modellauswahl)                    | model group                       | one provider in the model flyout, shown as bar, boxes or colors; `modelGroups.ts`                     |
| Dialograhmen                                    | dialog frame                      | holds role, chosen size and resize grips of every `Dialog`; size per kind                             |
| Gesehen-Liste                                   | seen list                         | what a session's conversation sent to the provider, with marks; `agent_seen.rs`, ADR 0047             |
