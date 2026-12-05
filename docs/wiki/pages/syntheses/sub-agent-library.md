---
title: Sub-agent library and figures
type: synthesis
tags: [agents, claude-code, sub-agents, settings, figures]
sources: [[claude-agent-flag-measurement]], [[claude-agent-frontmatter-reading]], [[sub-agent-models-research]], [[codex-subagent-model-measurement]], [[sub-agent-formats-measurement]], [[figure-motion-measurement-2026-11-22]]
created: 2026-11-15
updated: 2026-12-05
---

# Sub-agent library and figures

Specification and contract of Claude Code's sub-agent definitions in Hangar: listing them,
adding one from pasted text or a file, giving each a figure and starting Claude Code as one.
The view of running sub-agents is a different feature ([[agent-workflow-features]], item 23); it
only shows the figure of a known definition next to a running sub-agent of that type.

## Scope

- **Definitions:** Markdown files with a frontmatter (`name`, `description`, optional `model`,
  `color`, `tools`) in `~/.claude/agents` (global) and `<project>/.claude/agents` (project).
- **Settings > Sub-agents:** a switch with two sides, "From Hangar" (`isHangarAgent`) and
  "Others" (the user's own and project definitions and own Codex CLI files), each with its
  count; it starts on Hangar's side while that has entries (`pickSide` in `subAgentView.ts`), and a
  side clicked stays shown even when empty. An empty side says why (Hangar's: switched off via "Provide Hangar's sub-agents", or none in
  `~/.claude/agents`). Beside it the view: cards in a grid (whole figure 96 px high, name, two
  lines of description, place and model) or a table (face 32 px, name, description, place,
  Claude Code and Codex CLI model; place and Codex column, then description and models give way
  when the list is narrow, by container query). Side and view are remembered per computer in
  localStorage (`hangar.subAgentList`). Clicking a card or row opens one entry's details below
  it (across the whole grid, `grid-auto-flow: dense` keeps the card's row intact): every place
  it is defined (Global, Project <folder>, "from project <folder>, replaces the global one"),
  the whole description, the model fields and copies; actions Open (default editor), Change
  figure (Hangar's agents only, opens the picker) and Delete (global definitions only, asked
  inline). The picker names the
  built-in figures in words ("Developer 2") and marks only a figure the user chose, not one
  derived from the name. "New sub-agent" takes pasted text or a loaded `.md`
  file and saves it as a global definition.
- **Figures:** only Hangar's own sub-agents wear figures (`isHangarAgent`: the name starts with
  `hangar-`). Every other agent (the user's own, a project's, a Codex CLI definition, a built-in
  type such as `Explore` in the crew column) shows its initial on its frontmatter color, else on a
  color its name picks (`initialFigure`), and has no figure picker; a figure stored for such a
  name is ignored, not deleted. A Hangar agent takes a built-in figure, an own image (PNG, GIF,
  WebP, JPEG, also animated, at most 2 MiB) chosen from a file or pasted from the clipboard, or
  the default. Decided by the owner: a figure says the agent came with Hangar.
- **Starting:** Claude Code profiles (`takesAgent`) start as a definition with `--agent <name>`:
  from a small chevron beside the program in the sidebar's program list, shown only with at
  least one definition for the start target folder, which opens a menu (`agentStartItems`,
  the popup menu's keyboard: arrows, Enter, Escape) with each definition's face, name, origin
  and the first line of its description; and from quick access ("Start Claude Code as backend
  in hangar" per start place, a project definition's origin in its detail).
- **Session look:** a session started as a definition shows the figure in place of the
  program badge, with the badge small (42 %) on its lower right corner and a tooltip naming
  program and agent (`SessionLook.tsx`). Where there is room the whole figure stands there
  (`crop="full"`, a 2 : 3 portrait box): sidebar rows in the avatar form (30 px high, 42 px on a
  card), the rail (34 px), quick access and the broadcast dialog (28 px). Where there is not, the
  face takes the badge's size (`crop="head"`): the 14 px title line of a program group, search
  results (16 px), the split view's pane headers, the peek, the overview tiles and the drag ghost
  (18 px). Group headers keep the program badge: they stand for the program, not one agent.
- **Running sub-agents:** the sub-agent tree shows the whole figure (36 px high) of a running
  sub-agent whose `agentType` names a listed definition (an initial for any but Hangar's own).
  The crew column ([[crew-column]]) shows every running sub-agent, a built-in type without a
  definition with its initial.

- **Codex CLI definitions:** TOML files in `~/.codex/agents` and `<project>/.codex/agents`
  (`codex_agents.rs`), listed in Settings with a "Codex CLI" badge, model and effort. They never
  start as an agent (Codex CLI has no option for it, [[sub-agent-models-research]]) and are never
  created from Hangar's form.
- **Models:** per definition and as a default per program for every session Hangar starts
  (section "Models").
- **Copies in other programs:** the user's global Claude Code definitions are handed to every
  other installed program whose format is known, so far Codex CLI (section "Provision to other
  programs").

## Backend (`src-tauri/src/agent_defs.rs`, `agent_figures.rs`)

### Reading definitions

- The frontmatter is read leniently, not as strict YAML: the user's own files hold values like
  `description: Backend: logic, APIs` that strict YAML refuses. Keys start a line; indented lines
  continue a value; `|` and `>` blocks, quoted values, `[a, b]` and `- a` lists are understood;
  `tools` may be a comma separated text or a list. The first of two equal keys wins.
- Limits: 256 KiB per file, 256 files per folder (the rest is one `tooMany` problem), 32 project
  folders per listing, 2000 characters of description to the window.
- A broken file becomes a problem entry (`tooLarge`, `notText`, `noFrontmatter`, `missingName`,
  `invalidName`, `missingDescription`, `duplicate`, `link`, `unreadable`, `tooMany`), never an
  error of the listing. Settings lists them under "Not read".
- Links: a file that is a symlink or any reparse point is not read (`link`). The agents folder
  itself is reached with `no_links::metadata(.., FollowLocal)`: a local link (a dotfiles setup)
  is followed, one to another computer and network or device paths are not.
- Project folders come from the window (start places and the sessions' working folders), must be
  absolute and are read only below `<folder>/.claude/agents`; the home folder counts as global.

### Names

`valid_name`: lowercase ASCII letters, digits and hyphens, starting and ending with a letter or
digit, at most 64. A definition with another name is `invalidName`. The same rule decides what
`--agent` may get, so the name never needs quoting on a command line or in a cmd.exe launcher.

> [!question] Unverified
> Claude Code's own rule for names is assumed from its documentation ("lowercase letters and
> hyphens"); the 2.1.325 binary names no rule for agents ([[claude-agent-flag-measurement]]).

### Same name in several places

The listing keeps every file. The window groups one name into one row (Global and each project
named) and, for a start in a folder, takes that project's definition before the global one
(`defsFor`). Claude Code is assumed to resolve the name the same way at runtime; Hangar only
passes the name.

> [!question] Unverified
> That a project definition outranks a global one of the same name in Claude Code.

### Project definitions are marked

A repository brings its own definitions. Wherever one is offered (menu, quick access, Settings,
the session's tooltip) it says "from project <folder>", and "replaces the global one" when a
global definition has its name. Figures belong to names and so to the global definitions: a
project definition that overrides a global one never wears that figure but its initial on a
neutral grey (`defFigure`), so a repository cannot pass its agent off as the trusted one. The
sub-agent tree and the crew column judge this per session folder (`runningFigure` with the
session's `cwd`): an override in one project leaves the figures in every other project alone.
Only without a folder does any override keep the global figure off.

### Fields beyond the prompt

Claude Code 2.1.325 applies an agent's own frontmatter `hooks` and `mcpServers` also to the
main-thread agent (`--agent`) and skips them when the definition's folder is not trusted; a
frontmatter `permissionMode` is ignored where it would widen the inherited mode
([[claude-agent-frontmatter-reading]]). The backend reports which of these fields a definition
sets (`extras`); the window names them for project definitions ("brings hooks, mcpServers").

### Writing definitions

- `create_sub_agent(text, replace)`: checks the text like a file (same parser, same name rule),
  writes `~/.claude/agents/<name>.md` atomically (temporary file and rename, `persist::write_atomic`),
  CRLF becomes LF and a last line break is added. A definition of that name, or a file
  `<name>.md`, is only replaced with `replace`; the window asks first ("exists" error). Replacing
  writes the existing definition's own file, whatever it is called. A link is never written
  through.
- `delete_sub_agent(name)`: global definitions only; project files belong to their repository.
- `open_sub_agent(name, folder)`: opens the file found by the backend's own listing in the default
  editor; the window never names a path.
- A file that merely holds the name (a broken file, another definition, another case of the
  name such as `Backend.md`) is never offered for replacing: the new definition takes the first
  free name (`<name>-2.md` and so on, compared without case). Only a definition of that name is
  replaced, in its own file, after the window asked.
- A new file never overwrites one: the text goes to a temporary file in the same folder (unique
  per process and call), which is hard linked to its name (fails with `AlreadyExists` when taken); without hard links (FAT,
  some network drives) the file is created with `create_new`. Replacing uses the atomic rename.
- Windows device names (`con`, `nul`, `aux`, `prn`, `com1` to `com9`, `lpt1` to `lpt9`) are
  refused when a definition is created (`reserved`); existing definitions of such a name stay
  listed and startable.
- Errors reach the window as `{ kind, message, problem }` (`tooLarge`, `invalid` with the problem,
  `exists`, `reserved`, `notFound`, `io`).

### Figures

- Choice: `agent-figures.json` in the config folder, `{ version: 1, figures: { <name>: { kind:
  "builtin", id } | { kind: "image", file } } }`, at most 256 entries. Unknown ids, invalid names
  and image file names that are not `<sha256>.<png|gif|webp|jpg>` are dropped when read, so the
  file can never point outside the image folder.
- Limits when read: `agent-figures.json` at most 256 KiB, each own image at most 2 MiB read from
  disk (never more, no link followed: `persist::read_regular_capped`), at most 32 MiB of own
  images in one answer; images past it fall back to the derived figure.
- Own images: `agent-figures/<sha256>.<ext>` in the app's data folder, never in the user's
  `.claude` folder. The type comes from the bytes (`avatar::sniff`: PNG, JPEG, GIF87a/89a, WebP);
  SVG is refused (it can carry script). Checked again when read; a damaged file is left out.
  Unused image files are removed after every change.
- To the window as `data:` URLs (`sub_agent_figures`); the CSP allows no other images.
- Upload: the window reads the chosen file and sends it as Base64 (`set_sub_agent_figure`); the
  backend decodes at most 2 MiB worth of Base64.
- Clipboard: `paste_sub_agent_figure` reads the clipboard image with the same code as the
  screenshot paste (`clipboard_image::read`), scales it down to 256 px on the longer side (box
  filter with premultiplied alpha) and saves it as PNG. An animated clipboard image arrives as one
  frame.
- Errors reach the window as text with a stable code first (`[no_image]`, `[not_an_image]`,
  `[too_large]`, `[too_many]`, `[unknown_figure]`, `[invalid_name]`), as `ManagerError` does; the
  window words the first three itself (`figureErrorCode`) and never matches the English text.

### Starting as a definition

- Catalog field `agent_args` (Claude Code: `["--agent", "{agent}"]`, [[claude-agent-flag-measurement]]),
  inherited by a user profile that starts the catalog's program, like `prompt_args`.
  `ProfileView.takesAgent` tells the window.
- `create_session(..., subAgent)`: the manager refuses a name `valid_name` refuses
  (`InvalidSubAgent`) and a program without `agent_args` (`NoSubAgentStart`). The arguments go
  right after the start arguments and before a positional first prompt, as an argv array.
- The session keeps the name (`SessionInfo.subAgent`) across restarts and resume fallbacks, the
  workspace stores it (`SavedSession.subAgent`, checked again on save and load), and a restore
  starts it as that definition again. The session is named after the definition.

> [!question] Unverified
> Whether `--agent` combined with `--resume <id>` keeps the agent in the resumed conversation.

## Bundled definitions (`src-tauri/src/bundled_agents.rs`)

Hangar ships fifteen Claude Code definitions of its own (`hangar-backend`, `hangar-comfyui`,
`hangar-contracts`, `hangar-developer`, `hangar-finance`, `hangar-frontend`, `hangar-manager`,
`hangar-marketing`, `hangar-n8n`, `hangar-researcher`, `hangar-sales`, `hangar-security`,
`hangar-social-media`, `hangar-sysadmin`, `hangar-tester`) as
`src-tauri/bundled-agents/<name>.md`, embedded at compile time (`include_str!`), so nothing is
read from the installation folder at run time. A test keeps every file parsable with `parse_def`
and its `name` equal to its file name. The owner decided that every user gets them without doing
anything. The `hangar-` prefix keeps them apart from the user's own names (and gives them their
figures). Their prompts name no other role by its file name ("a frontend specialist", "the
fitting role among the available sub-agents"), and their house rules defer to the project's own
rules and name the instruction files of every program Hangar copies them to (`CLAUDE.md`,
`AGENTS.md`, `GEMINI.md`, `.github/copilot-instructions.md`), so they read right in any project,
with any set of agents and in every target program. Descriptions stay short (one sentence of
scope, one of when to use, one limit; about 3,600 characters for all fifteen), because Claude Code
puts every description into the main session's context; "use proactively" stands only in
`hangar-tester`, `hangar-security` and `hangar-manager`, which the main agent should call without
being asked. They set no `model`, so they take the session's model: a fixed `opus` would cost
users who never chose it. The user may choose one per role in Settings (section "Models"); the
copy stays Hangar's then ("Manifest instead of a marker"). `color` stays, and so do the tool
fields: `tools` as an allowlist for the roles that only write documents (`hangar-contracts`,
`hangar-finance`, `hangar-marketing`, `hangar-sales`, `hangar-social-media`), and
`disallowedTools: Write, Edit, NotebookEdit` for `hangar-researcher`, which so keeps `Bash` and
the session's MCP tools for research but cannot edit files. Claude Code's documentation
(code.claude.com/docs/en/sub-agents, read 2026-12-05): an omitted `tools` "inherits every tool
available to subagents", MCP tools included, and `disallowedTools` lists "tools to deny, removed
from inherited or specified list". MCP tools with side effects stay reachable for the researcher;
its prompt keeps it read-only there.

- **Switch:** "Provide Hangar's sub-agents" in Settings > Sub-agents, on by default, stored as
  `bundledOff` in `sub-agent-settings.json` (`main_store.rs`, main window only).
- **When:** at the app start before the copies in other programs, and in every copy run
  (`sync_all` in `commands.rs`: `sync_sub_agents`, after creating or deleting a definition, after
  a switch). The copies in Codex CLI follow in the same run, as they read `~/.claude/agents`. One
  run at a time (own lock, the manifest is read and written whole); the switch is read once the
  run holds the lock, so an older run cannot undo a newer switch. Nothing happens while no agent
  program that reads definitions is installed: Settings shows the switch only then, and Hangar
  creates no `~/.claude` on such a machine.
- **Manifest instead of a marker:** a marker line would end up in the prompt. Hangar keeps
  `bundled-agents.json` in its local app data folder: per name either `provided` with the SHA-256
  of the text it last wrote with LF line ends and without the frontmatter's `model` field (the
  field's lines exactly as `set_frontmatter_model` removes them,
  `agent_models::take_frontmatter_model`), or `removed` (`copy_hash`). Every check of a copy
  (update, removal, left-aside files, listing, adoption) hashes the file the same way, so a copy
  that differs from Hangar's text only in its `model` field (added, changed or removed) or in its
  line ends (an editor that writes CRLF) is still Hangar's: choosing a model for a role in
  Settings must not cut it off from updates. A missing or damaged manifest is empty, so every
  existing file then counts as the user's, except one that holds a text Hangar shipped (see
  "Foreign file"). A manifest that exists but cannot be read (locked, a folder) stops the run
  without a change, so a passing error never forgets Hangar's copies.
- **Manifests from 0.20.0 and before** hold the hash of the whole file. Hangar always wrote LF
  (`agent_defs::file_bytes`), no shipped text ever had a `model` line (`git log -G"^model:" --
  src-tauri/bundled-agents` is empty), and the text without a field it does not have is the text
  itself, so those hashes equal the new ones: old entries
  keep matching without a format change or migration (test
  `a_manifest_from_before_models_counted_still_matches`). A shipped text that gets a `model` line
  later needs no migration either, as its hash is then written in the new way.
- **Creating:** a name no global definition holds, by file name (`<name>.md` in any case, also a
  broken file) or by `name` in another file, gets `~/.claude/agents/<name>.md`: LF line ends,
  written to a temporary file and hard linked to its name, or created with `create_new` where hard
  links are missing (`agent_defs::write_exact`). A file that appears meanwhile wins and the name
  counts as taken.
- **Updating:** a `provided` copy whose text without the `model` field still matches the
  manifest's hash is Hangar's; when the embedded text differs, it is replaced and the hash
  updated. The copy's `model` field goes over to the new text exactly as it stood (its lines,
  also a quoted value or a comment; where the new text has no `model` field, as its last field),
  so the model the user chose stays (`agent_models::put_frontmatter_model`). A copy whose text is
  current is left alone, whatever its model and wherever its `model` line stands.
- **Move first, then check:** replacing and deleting never trust an earlier read. The copy is
  renamed to a temporary name in the same folder (`take_if_unchanged`), and the hash of the
  renamed file decides: equal, it is deleted or the new text is created under the name with the
  same never-replacing write as a new copy (a file that took the name meanwhile wins); not equal,
  it is put back with a hard link that fails on a taken name, so an edit made between the check
  and the change is never lost. The `model` field that goes over to the new text is read from the
  renamed file, so a model changed between the first read and the move is the one kept.
  Hangar's own model change of a global Claude Code definition (`agent_defs::set_model`) holds
  the same lock as a run, so the two never interleave.
- **Left aside:** a crash or failure between moving and finishing leaves
  `.<name>.md.<pid>.<n>.old`. Every run looks for them first: put back when the name is free (so
  the copy is not taken for one the user deleted), deleted when they hold Hangar's unchanged copy
  and either no `model` field or the same one as the file under the name (else the model the user
  chose would be lost), else left alone, as they may hold the user's text.
- **Edited:** a copy whose `copy_hash` differs from the manifest's (or that is no longer a plain
  file) belongs to the user from then on: it leaves the manifest and is not touched again, unless
  its text later matches a text Hangar shipped again (see "Foreign file"). A model plus any other
  change is an edit; so are a second `model` line, blank lines added after the field and a BOM.
- **Foreign file:** a file of a bundled name without a manifest entry is never touched, with one
  exception: `<name>.md` whose `copy_hash` is the current text's or one of the texts Hangar
  shipped for that name before (`SHIPPED` in `bundled_agents.rs`) is taken over (`adopted`: a
  `provided` entry with the file's own hash), while the switch is on. An earlier text is then
  updated in the same run like any copy of Hangar's: LF line ends, the model kept. This keeps the
  rule's purpose, that nothing of the user's is ever lost or displaced: such a file holds nothing
  of the user's but possibly a model and its line ends, the update keeps the model, and the text
  it replaces is Hangar's own, which the user could not tell from a copy Hangar wrote. It heals
  the cases where Hangar lost track of its own copy: a lost or damaged manifest, a copy Hangar's
  other instance wrote (see "Shared folder"), a copy the user had edited and then set back to a
  text Hangar shipped, and above all the copies 0.20.x dropped from the manifest because the user
  chose a model for them (measured on the owner's machine on 2026-12-05: `hangar-researcher.md`
  and `hangar-tester.md` held the 0.20.x text with `model: sonnet` and CRLF and stood in no
  manifest; all fifteen `hangar-*.md` there match a `SHIPPED` hash). Anything else, also a text
  Hangar never shipped, stays the user's. A `removed` entry is never adopted from: the user deleted
  that copy, and a file of that name that appears later is theirs. Switching off adopts nothing.
- **Shipped texts (`SHIPPED`):** per name the `copy_hash` of every text Hangar has shipped,
  taken from the history of `src-tauri/bundled-agents` (commits 4374042 and eb9fc30, both first
  released in 0.13.0 and unchanged up to 0.20.0) plus the texts rewritten for 0.21.0: 31
  entries, two per name and three for `hangar-manager`. All 31 were recalculated from those
  commits and the working tree on 2026-12-05 (SHA-256 of the text with LF line ends; no shipped
  text has a `model` field). Whoever changes a text there adds the new text's hash and keeps
  every old one, so a copy of the old text is still taken back once it is no longer current. A test
  (`every_current_text_is_listed_as_shipped`) fails while a current text is missing and names the
  line to add; another checks that every entry names a bundled definition and is 64 hex
  characters.
- **Deleted:** a `provided` copy that is missing is marked `removed` and not created again.
- **Unreadable for now:** a copy another program holds locked is left as it is and stays in the
  manifest; the next run updates or removes it.
- **Switched off:** unchanged copies are deleted, also one the user only gave a model (the switch
  asks for Hangar's roles to go, and a model chosen for one of them is a setting of that role),
  edited ones stay, and the manifest forgets every name except a copy that could not be read or
  deleted. Switching on again therefore creates whatever is missing, also copies the user had
  deleted: turning the switch on is the user's deliberate choice.
- **Shared folder:** the main instance and the preview (`com.feoren.hangar.preview`, own data
  folder) both write `~/.claude/agents`, each with its own manifest. The instance that did not
  create a copy used to see a foreign file; it now adopts it while the text is one it knows. Once
  one instance ships a newer text, the other (older) one sees a changed copy and lets it go (as
  before), and adopts it again when its own text catches up; the newer instance knows the older
  text from `SHIPPED` and keeps updating. A model set from either instance no longer cuts
  the copy off in the other. Unchanged by this: an instance without an entry creates a copy the
  other instance's user deleted. Measured only in tests, not with two running instances.
- **Listing:** `sub_agent_library` names the global definitions that are unchanged bundled copies
  (`bundled`); Settings adds "From Hangar" to their place. A project file of a bundled name is the
  repository's and is never marked. `unchanged` walks the embedded list and only looks names up
  in the manifest, so a manifest key such as `../evil` never becomes a path; a run drops keys
  that name no bundled definition.
- **Copies in Codex CLI:** a name that only Hangar's unchanged copy holds goes to Codex CLI more
  carefully than the user's own definitions (`agent_provision::sync_with`, `bundled`): its copy
  only takes a free name in `~/.codex/agents` (or updates Hangar's own copy there, found by its
  marker), never sets a user's file of that name aside as `.bak`, and never reaches a project's
  `.codex/agents`. The user never asked for these agents, so they must not displace anything. A
  role the user gave a model stays in `unchanged` and so stays this careful (test
  `a_copy_with_a_model_still_goes_to_codex_carefully`); the model itself never moves to a copy.

> [!question] Open: a read-only sandbox for read-only roles
> `hangar-researcher` (`disallowedTools: Write, Edit, NotebookEdit`) and any other read-only
> definition cannot be made read-only in Codex CLI from their copy: Codex CLI's documentation
> on custom agents says `sandbox_mode` and `approval_policy` in a custom agent file "don't override
> the parent configuration"; a sub-agent inherits the parent turn's sandbox (learn.chatgpt.com,
> docs/agent-configuration/subagents, read 2026-11-21, Codex CLI 0.171.0 installed). Hangar
> therefore writes no `sandbox_mode`. [UNVERIFIED] in Codex CLI's source code and at run time.

## Models (`src-tauri/src/agent_models.rs`)

Evidence: [[sub-agent-models-research]] (Claude Code 2.1.325, Codex CLI 0.169.0),
[[codex-subagent-model-measurement]] (Codex CLI 0.171.0, live).

- **Program per catalog entry:** `agent_program = "claude" | "codex"` in `agent_catalog.toml`,
  inherited like `prompt_args`. It decides the definitions' format and folder and how a session
  takes the default model. `ProfileView.agentProgram` tells the window; the library answer names
  the installed ones (`installed`).
- **Values:** a model is `[A-Za-z0-9][A-Za-z0-9._:-]*`, at most 64 characters, never `inherit`;
  such a value needs no quoting in a frontmatter, a TOML string, a variable or a cmd.exe
  launcher. Claude Code offers the aliases `opus`, `sonnet`, `haiku`, `fable` (Fable marked as
  clearly more expensive) and "another id"; `opusplan` and the `[1m]` forms are not offered, as
  both change more than the model. Codex CLI takes a free model with suggestions (the main
  `model` of `~/.codex/config.toml`, the models its definitions name) and the efforts `low`,
  `medium`, `high`, `xhigh`, `max`: the ones every model of the account's catalog lists
  (0.171.0). `minimal` (no model takes it), `none` and `ultra` (only some do) are not offered: a
  sub-agent whose effort its model does not list is not started at all
  ([[codex-subagent-model-measurement]]). A value a file holds that is not offered is shown as it
  is and kept until the user changes it; changing only the model of a definition holding such an
  effort is refused with the hint to choose another effort first. A stored default `minimal`,
  offered before the measurement, is dropped on reading so the model and switches still load;
  any other refused value (an unknown Codex effort, any effort for Claude Code) still gives the
  defaults.
- **Per definition:** `set_sub_agent_model(program, name, folder, model, effort, confirmed)`.
  Claude Code: only the frontmatter's `model` line is replaced where it stands, added as the
  last field or removed with its continuation lines; BOM, line breaks and every other byte stay
  (`set_frontmatter_model`). Codex CLI: `model` and `model_reasoning_effort` through `toml_edit`,
  which keeps the rest of the file and the value's comment (`set_toml_model`); a copy Hangar
  keeps is written again whole with its marker. "Same as main session" removes the field rather
  than writing `inherit`: the file then reads as the user would write it, and the program's own
  order applies (field, then default, then the main session's model). A project's file belongs
  to its repository: the backend refuses it without `confirmed` (`confirm`), and the window asks
  inline first. A model set on one of Hangar's bundled copies keeps it Hangar's: it still shows
  "From Hangar", follows new versions and keeps the model (section "Bundled definitions",
  "Updating").
- **Default per program:** `sub-agent-settings.json` in the local app data folder, beside the
  other protected settings (`main_store.rs`, main window only, checked on reading and writing).
  "Not set" is the default. Applied at every agent process start (also restart and fallback):
  Claude Code gets `CLAUDE_CODE_SUBAGENT_MODEL=<model>` unless the profile sets the variable
  itself; Codex CLI gets `-c agents.default_subagent_model=<model>` and
  `-c agents.default_subagent_reasoning_effort=<effort>` as argv elements before the start
  arguments (before `resume --last`). The value goes unquoted when TOML would not parse it (Codex
  CLI then takes the raw text), quoted otherwise (`1.5`, `true`); a quoted one cannot pass a
  cmd.exe launcher (npm's `codex.cmd`) and is left out with a logged warning. A field in the
  definition beats the default in both programs; running sessions keep theirs until restarted.
  `tests/pty.rs` checks the variable in a real ConPTY session, also after a restart.

Measured with Codex CLI 0.171.0: both `-c` overrides reach a sub-agent started by `spawn_agent`
(its rollout runs the set model and effort) ([[codex-subagent-model-measurement]]).

> [!question] Unverified
> - The effort catalog is per account and release; another account may list other efforts.

## Provision to other programs (`src-tauri/src/agent_provision.rs`, `codex_agents.rs`)

The owner wants the sub-agents added in Hangar to work in every agent CLI. Source: the global
Claude Code definitions (`~/.claude/agents/*.md`); project definitions stay with their
repository.

- **When:** at the app start (global folders and the stored start places, off the main thread),
  after creating or deleting a definition, after a switch in Settings, and whenever the window's
  set of folders changes or Settings opens (`sync_sub_agents(folders)`). One run at a time
  (`run_lock`, also held by a model change of a copy). No watcher.
- **Which folders:** the global `~/.codex/agents` and the `.codex/agents` of project folders the
  backend knows itself (`known_folders`): the sessions' working folders, the main repository of
  each session in one of Hangar's worktrees (read from the worktree's `.git` file, counted only
  when the worktree's repo dir name is that repository's) and the stored start places
  (favorites, recent, `MainPrefs`). Folders the window names count only where they are among them
  (`permitted`); the same holds for opening a project's file and for a model change of it, which
  is also refused when the project's `.claude`, `.codex` or their `agents` folder is a link. The
  listing names these folders (`editable`): a folder chosen for the next start but not started
  yet is listed without the open button and the model field, with a hint to start a session
  there.
- **Which programs:** every installed catalog program whose `agent_program` is not Claude Code
  and whose format was measured: Codex CLI, GitHub Copilot CLI from 1.0.114, OpenCode from 2.3.2
  and Gemini CLI from 0.70.0 ([[sub-agent-formats-measurement]]). The three Markdown programs
  count as installed only when the version query (ADR 0003) shows that version or a newer one
  (`agent_provision::min_version`); an unknown version or OpenCode 1.x gets nothing. A program
  that is not installed gets no folder and keeps its files. A switch per program ("Provide my
  sub-agents in Codex CLI"), on by default; off removes Hangar's copies and puts the replaced
  files back. Only Claude Code and Codex CLI take a default model in Settings
  (`DefProgram::takes_model`); the others show only their switch, with a help text that leaves
  out the project sentence (`subAgentLib.provideHelpGlobal`).
- **Format mapping, Markdown programs (`md_agents.rs`):** `---`, the marker line, then
  `name: "<name>"` (Copilot CLI and Gemini CLI), `description: "<whole description>"` (a YAML
  double-quoted scalar, one line, `"`, `\`, line breaks and control characters escaped),
  `mode: subagent` (OpenCode), `---`, a blank line and the prompt (CRLF as LF, one closing line
  break). Nothing else: Gemini CLI 0.70.0 rejects any unknown key. So `tools` and
  `disallowedTools` do not move over either (nor to Codex CLI, see below): a role that is
  read-only in Claude Code (`hangar-researcher`, whose `disallowedTools` deny `Write` and `Edit`) is
  read-only in Copilot CLI, OpenCode and Gemini CLI only through its prompt, never by a tool
  list those programs enforce. Files and folders:
  `~/.copilot/agents/<name>.agent.md`, `~/.config/opencode/agents/<name>.md`,
  `~/.gemini/agents/<name>.md`; backups `<file>.bak`, which none of them reads. A set
  `COPILOT_HOME`, `XDG_CONFIG_HOME` or `GEMINI_CLI_HOME` moves the folder the program reads;
  Hangar writes to the default one. The marker is the second line (a YAML comment, read by all
  three, measured), same text and hash rule as for Codex CLI, over every byte after it.
- **Same name, Markdown programs:** Copilot CLI and OpenCode know an agent by its file name, so a
  user's `manager.md` (Copilot CLI also `manager.agent.md`) is that agent and is replaced in
  place. Gemini CLI knows an agent only by its `name` ([[sub-agent-formats-measurement]]), so
  there a file counts for a definition by its `name` or by Hangar's intact marker: a user's
  `lead.md` with `name: manager` is replaced in place. A file `manager.md` holding another valid
  name (`name: lead`, Gemini CLI's slug rule) is the user's agent "lead": it stays byte for
  byte, nothing is set aside, no copy is written, and the run reports `nameTaken` for the
  definition until the user renames the file. A file of that file name without a readable or
  valid `name` (Gemini CLI would refuse it anyway) still counts by its file name and is
  replaced. A file starting with `_`, which Gemini CLI skips, is left alone. Hangar's unchanged
  bundled definitions report no `nameTaken`. No model moves over.
- **Project folders, Markdown programs:** never touched. Copilot CLI ranks its user folder above
  a project's anyway, and OpenCode's and Gemini CLI's project agents belong to the repository.
- **Format mapping, Codex CLI:** `name` is the definition's name, `description` its whole
  description, `developer_instructions` the Markdown prompt below the frontmatter (line breaks
  around it trimmed, CRLF as LF) as a multi-line literal string (`'''`), or as a multi-line basic
  string with escapes for backslash, quote and control characters when the prompt holds `'''`,
  ends with `'` or holds control characters. Not copied: `model` (Claude Code's aliases mean
  nothing there; the copy's own model comes from Settings), `tools` (Codex CLI names its tools
  differently; neither is `disallowedTools`), `color`, `hooks`, `mcpServers`, `permissionMode`.
- **Marker:** the first line `# Managed by Hangar from ~/.claude/agents/<name>.md.` (plus
  ` Replaced file kept as <backup>.` after a replacement) and ` sha256:<hex>`, the hash over every
  byte after that line. Only a file whose marker is intact is Hangar's; a copy edited by hand
  fails the hash and counts as the user's. The backup it names must be `<name>.toml.bak` or
  `<name>.toml.bak.<n>` of its own definition, else the marker is not Hangar's. Each run reads the
  marker again from the file it writes or removes, not from the earlier listing.
- **Same name (decided by the owner):** a user's file under a definition's name (its file name
  `<name>.toml` or its `name` field, also a broken file of that file name) is replaced: first set
  aside as `<name>.toml.bak`, or `.bak.2` up to `.bak.100` when taken (named after the
  definition, so the marker can always name it; hard linked or created anew, never overwriting
  one), then the copy is written atomically over it, naming the backup in its marker. Its model
  and effort move over to the copy. Other names are never touched.
- **A copy edited by hand:** set aside as the next backup, the new copy keeps naming the user's
  original backup, so removing the copy later brings the original back and the edited text stays
  as a backup. Settings names every backup of a copy (`backups`).
- **Global folder:** a missing copy is created (`<name>.toml`, never replacing a file that
  appeared meanwhile), and a copy is found by its marker as well. **Project folders:** only files
  that already hold a definition's name, by file name or `name` and never by the marker's source
  (a repository could forge a marker to steer a copy into any of its files), and only files git
  does not track (`git ls-files --error-unmatch`, argv; no repository: not tracked; a git that
  cannot answer: tracked). A tracked file stays and outranks the global copy in that project;
  Settings says "Project file in <folder> covers your copy". No new project file is created.
  `.codex` and `.codex/agents` of a project must not be links (checked from the project folder
  down), else the folder is skipped (`link`); the global folder follows local links like the
  definitions.
- **Removal:** a copy whose definition is gone is removed and its backup renamed back into its
  place; in a project only when git does not track it.
- **Issues:** each run reports what it left alone as `{ program, scope, folder, file, name, kind }`
  with a stable kind (`unreadable`, `io`, `offMachine`, `noBackupName`, `tracked`, `link`,
  `nameTaken`), file
  and folder names only. The newest run's issues come with the listing (`syncIssues`); Settings
  lists failures below the switch and names the reason in the definition's row; a failed
  `sync_sub_agents` call shows as the library's error.
- **Limits and safety:** names follow `valid_name`, Windows device names are skipped; paths are
  only `<home or known folder>/.codex/agents/<file>` and, for the Markdown programs,
  `<home>/.copilot/agents/<file>`, `<home>/.config/opencode/agents/<file>` and
  `<home>/.gemini/agents/<file>`; the same read limits as for definitions; writes are atomic. A
  global folder that is a link to a folder on this machine is followed (dotfiles), a file that is
  a link is never written through.
- **State in the window:** derived from the listing (`codexDefs` with `managed`, `backup` and
  `backups`, `mdCopies` and `syncIssues`): provided, replaced with the backups named, or why not.
  `mdCopies` lists Hangar's copies (intact marker) in the global folders of the Markdown
  programs that are targets here, `{ program, name, file, backup, backups }`, the backups being
  the `<file>.bak` and `.bak.<n>` names of the definition beside it (at most 16, names only;
  `agent_provision::md_copies`). The row of a global definition shows one line per Markdown
  program that gets copies ("Gemini CLI: replaced, kept as ~/.gemini/agents/manager.md.bak"),
  with the reason from that program's issue when the copy is missing.

> [!question] Open: other programs
> Qwen Code is not installed here, so its format was not measured and it gets no copies (left
> out, not greyed out). OpenCode 1.x is not measured either. A new target needs its format
> measured, then a variant of `DefProgram`, a renderer, a version floor and `agent_program` in
> its catalog entry ([[sub-agent-formats-measurement]]).

## Window

- `subAgentModels.ts`: model rules, options, settings and copies (pure). `SubAgentModelField.tsx`:
  the model field. Settings shows the defaults on top ("Default model for all sub-agents", only
  installed programs), then the list (`subAgentView.ts`: sides, default side, stored view; pure
  and tested) whose details hold "Claude Code [model]" and "Codex CLI [model] [effort] ·
  provided", and the user's own Codex CLI definitions with a badge.
- `subAgentLibrary.ts`: pure checks of the backend's answers, grouping, `defsFor`, default figure.
- `subAgentLibraryStore.ts`: one shared state; read on start, when the set of folders changes,
  when Settings opens and after a change.
- `AgentFigure.tsx`, `SessionLook.tsx`, `SubAgentSettings.tsx`, `agentStartMenu.tsx` and its
  chevron in `Sidebar.tsx`, quick access items in `launcherItems.ts`, the figure in
  `SubAgentTree.tsx`.

### Default figure

Only for a Hangar agent (`hangar-<role>`), without a chosen figure: the `<role>-01` figure a word
after the prefix points to (`ROLE_WORDS`: `backend`, `developer`, `frontend`, `manager`,
`researcher`, `security`, `tester`, `marketing`, `sales`, `social`, `sysadmin`, `n8n`, `comfyui`,
`finance`, `contracts` to their figures, plus synonyms such as `devops` or `legal`), else a
built-in figure picked by a hash of the whole name from the frozen `NAME_FIGURES`, the same on
every start. Every bundled agent carries its own role word, so each wears its role's first figure;
a test keeps the default figures of all files in `src-tauri/bundled-agents/` distinct. Until the
owner drew figures for `hangar-comfyui`, `hangar-contracts`, `hangar-finance`, `hangar-n8n` and
`hangar-sysadmin`, they wore figures fixed by name (`PICKED_FIGURES`, now gone); none of them had
shipped in a release, so no figure a user saw moved.
Any other name gets its initial (`initialFigure`), see "Figures" above. A project's own
definition never wears a figure, also under Hangar's prefix; a project copy with the global
definition's fingerprint is that agent and wears its figure.

### Built-in figures

41 chibi figures supplied by the owner, `<role>-<nn>`: backend 1 to 3, comfyui 1, contracts 1 and
2, developer 1 to 4, finance 1 and 2, frontend 1 to 4, manager 1 to 4, marketing 1 and 2, n8n 1 to
3, researcher 1 to 4, sales 1 and 2, security 1 to 3, social-media 1 and 2, sysadmin 1 and 2,
tester 1 to 3. The 1254 px square masters (each as PNG and WebP) stay outside the repository;
`tools/figures.py <in> <out>` takes one source per name (PNG before WebP before GIF) and turns it
into a portrait WebP with alpha, 240 x 360 px (2 : 3): the empty margin is cut to the visible
pixels (alpha above 8), the figure is scaled to fit with a 2 px margin, centered horizontally and
standing on the bottom edge (Lanczos, quality 82, method 6, 15 to 36 KiB each). A tall figure
fills the height and its head sits at the top; a wide one (props held out to the side) fills the
width and sits lower, up to 67 px of 360. The script prints that top per file, and
`FIGURE_TOPS` in `subAgentLibrary.ts` lists every top below the margin; a test in
`tools/test_figures.py` measures the bundled files and keeps the list equal to them. The script
is deterministic: run over the masters it reproduces every bundled file byte for byte, which is
how a changed master is found.
The settings name each figure in words ("Contracts 2", `figureName` with `subAgentLib.role.*`).
Vite bundles them (`import.meta.glob`); the Rust list `agent_figures::BUILTIN`, the TypeScript
list `BUILTIN_FIGURES` and the files are kept equal by tests.

### Whole figure and head

`AgentFigure` draws the whole figure (`crop="full"`) in a 2 : 3 box, `size` being its height, and
for tight places the face (`crop="head"`) in a round box: the top 39 % of the figure, centered
(`.agent-figure.head img`: width 170 %, left -35 %, top 0 for a figure that fills the height). A
wide figure sits lower in its file, so `AgentFigure` sets `--figure-lift` to its top from
`FIGURE_TOPS` minus the 2 px margin, and the image moves up by that share of the 360 px file
(`top: calc(-255% * lift / 360)`, the image being 255 % as tall as the box). Without the lift
such a round showed only hair. The head is not scaled up: a scaled head of a wide figure loses its
mouth at the lower edge of the round. An own image is always shown whole
(`object-fit: contain`), also in the round box. An initial on its color is a round badge in the
head form and a tall capsule in the full form.

### Motion

No CSS moves a figure (the old breathing and bobbing, `busy` and the `still` flag are gone; a test
in `AgentFigure.test.tsx` forbids animation, transition and transform on every figure rule). Only
the attention ring around a waiting session's figure in the rail pulses, like a badge's. An own
animated GIF or WebP keeps its own animation: Hangar shows an own image as the user gave it and
never swaps it.

### Idle loops

Decided by the owner: the bundled figures get a calm idle loop (body and feet stay, a short look,
a smile, hair moving slightly; no dancing or bouncing), with the setting "Figures: Animated /
Still" in Settings > Sub-agents > Display, animated by default.

- **Files:** `src/assets/sub-agents-animated/<id>.webp`, animated WebP with alpha, 160 x 240
  (2 : 3 like the stills), 80 frames at 16 fps (5 s), endless loop, the figure in the same place
  as in its still file (feet on the same line). Any subset may exist; `figureFiles.ts` globs both
  folders (`import.meta.glob`, `?url`, eager), so only URLs are in the script and Vite emits each
  file as its own asset, read when an image first shows it. A figure without a loop stays still;
  a test keeps every loop's name a built-in figure id. The choice in Settings is left out while no
  loop is bundled.
- **When a figure moves** (`figureMotion.ts`, pure; `useFigureMotion.ts`, one store per window):
  the setting says animated, the system does not ask for reduced motion
  (`prefers-reduced-motion: reduce`), power saving is not active (`usePower.ts`), the window is
  not hidden (`document.visibilityState`) and the figure is on screen (one shared
  IntersectionObserver; a figure in a scrolled-away list or a hidden pane counts as off screen).
  Otherwise it shows its still file. An `<img>` with an animated WebP cannot be paused, so standing
  still means swapping `src`. The next file is decoded first (`useDecodedSource`: `decode()` on a
  detached image, then the swap; a failed decode swaps anyway), so the swap never paints an empty
  frame, and both files hold the figure in the same place (measured within 1.3 px of the scaled
  still), so it does not move. An unwatched figure forgets its last on-screen answer, so after a
  still phase it moves again only once the observer has answered anew.
- **Hint:** while reduced motion or power saving keeps the figures still although "Animated" is
  chosen, the setting's help line says why instead of its usual sentence
  (`settings.figureMotionReduced`, `settings.figureMotionSaving`).
- **Only whole figures:** `crop="full"` plays the loop, the face crop (`crop="head"`, 14 to 30 px)
  stays still. Decided against the suggestion to animate it too: at that size the idle loop is a
  flicker of a few pixels in busy places (pane headers, search results, the crew strip) and still
  costs decoding 80 frames.
- **Cost** ([[figure-motion-measurement-2026-11-22]]): about 1.0 to 1.4 MiB per loop, so about
  48 MB for all 41 in the bundle and the installer (WebP does not compress further); ten visible
  loops took about 2 to 8 % of one core in headless Edge with software rendering, the same ten
  stills about 0 to 1 %.
- **In the program file:** Tauri 2.12 embeds `dist` in the binary (`tauri-codegen` 2.7.4
  `embedded_assets.rs`: each file Brotli-compressed, quality 9 for release builds, through
  `include_bytes!`; `tauri-utils` 2.10.2 `assets.rs` decompresses a file on each request). So the
  loops make `hangar.exe` and each installer and update about 48 MB larger and the release build
  slower; at start nothing is decompressed, a loop is read and decompressed only when an image
  asks for it. That the OS maps the executable's pages on demand rather than reading the whole
  file at start is the usual behavior of Windows and Linux loaders, not measured for Hangar.

> [!question] Unverified
> - Whether WebView2 reports `visibilityState` "hidden" for a window hidden to the tray, not only
>   for a minimized one.
> - CPU and memory in WebView2 with GPU compositing; only headless Edge without a GPU was measured.
> - Whether a loop restarts at its first frame after a swap: Chromium may share one animation
>   timeline between all images of the same file.
