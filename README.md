<p align="center">
  <img src="docs/images/logo.svg" alt="Hangar logo" width="96" height="96">
</p>

<h1 align="center">Hangar</h1>

<p align="center"><strong>Run AI coding agents as a team.</strong></p>

<p align="center">
  <a href="https://hangar.feoren.com">Website</a> ·
  <a href="https://github.com/feoren/hangar/releases/latest">Download</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#teams-and-privacy">Teams and privacy</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <a href="https://github.com/feoren/hangar/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/feoren/hangar/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/feoren/hangar/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/feoren/hangar"></a>
  <a href="#status"><img alt="Status: beta" src="https://img.shields.io/badge/status-beta-orange"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://buymeacoffee.com/feoren"><img alt="Buy me a coffee" src="https://img.shields.io/badge/buy%20me%20a%20coffee-support-ffdd00?logo=buymeacoffee&logoColor=black"></a>
</p>

AI coding agents are fast. Put a whole team of people behind them and the hard part is no longer
writing code, it is knowing who changes what: two agents rewrite the same file, a task gets done
twice, a question waits unseen in some terminal. **Hangar is the shared control room for that.**

Every teammate runs Claude Code, Codex CLI, Gemini CLI, Aider or any other command-line tool in
Hangar on their own machine. Hangar shows the whole team, live, which agent works on which task and
which files it changes, lets people reserve tasks, and warns before two agents collide. Everything
shared with the team is end-to-end encrypted, and Hangar works just as well for a single person.

Hangar brings no model and makes no API calls of its own: it runs the tools you already use, with
your own accounts, on your own machine. The desktop app is open source under the MIT license.

<a id="status"></a>

> [!NOTE]
> **Hangar is in beta.** It is used every day, but features and settings may still change between
> versions, and some rough edges remain. Please [report what you run into](https://github.com/feoren/hangar/issues).

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/hangar-light.png">
  <img alt="Hangar with the session Webhooks: Claude Code leads three sub-agents, and the crew beside its terminal shows hangar-backend, hangar-frontend and hangar-tester with portraits, run time, current step and the files they touched. Hangar's status line stands under the prompt. The sidebar groups four sessions by project with their models, states and link groups: two work, hangar-security has waited for 12 minutes and Refund docs is done; below, Recently opened offers the work states Checkout release and Mobile beta. The top bar shows the local model servers Ollama, LM Studio, Llama, Unsloth and Magnitude running and Strata off" src="docs/images/hangar-dark.png">
</picture>

## Features

### Sessions and agents

- **Every agent in one window.** Claude Code, Codex CLI, Gemini CLI, Aider and many more command-line
  tools (23 agents in all) are detected automatically and start with one click, each with its own icon in one
  consistent style. PowerShell, Command Prompt, WSL and any other command work the same way.
- **Recently opened.** The sidebar keeps the sessions you started last, with program, folder, title
  and when you used them, in a group of its own above New session. One click starts one again in
  its folder and resumes its conversation, Ctrl+Shift+O reopens the newest, and what is open
  already stays out of the list. Work states remember sessions together with their panes and link
  group: one click opens all of them again.
- **Sessions that keep running.** Every session runs in the background while you work in another
  one, and comes back with its history after Hangar restarts. The house button in the sidebar puts
  them aside and shows a calm home view: one card per repository with its sessions, open changes,
  newest commits and dev servers, and a calendar of your commits over the last year with weekday
  names and a legend.
- **Pick a model when you start.** The "›" next to Claude Code, Codex CLI, Gemini CLI and others
  under New session opens their models, and local models from Ollama, LM Studio, Llama
  (llama.app), Strata, Unsloth and Magnitude as well, on this
  computer or at an address you set in Settings, such as another machine in your network. For a
  model that reasons, pick the effort too, such as low, medium or high; Codex CLI offers its
  current models straight from its own list. Small pills in the top bar show whether Ollama,
  LM Studio, Llama, Strata, Unsloth and Magnitude run and how many models they hold, and say when a program
  runs without its server. A click on a pill starts the server, finds and installs models or
  opens the server's app, wherever that works on your computer. The providers stand apart as bars,
  boxes or colors, whichever you pick under _Settings > Appearance_. Drag the programs under New session into the order you like.
- **Local models that fit your PC.** A traffic light beside each local model shows how it runs on
  your computer: ●●● smooth, ●●○ slow, ●○○ too big, and a bar shows how much of it lies in graphics
  memory, RAM and on the SSD: as the server reports it once loaded, as an estimate before. The model
  search starts with what runs well on your computer and installs with one click in Ollama, LM Studio
  or Magnitude. _Settings > Providers_ gives every
  local server its own address and key; keys stay in your system's keychain.
- **Hundreds of models through OpenRouter.** Enter your OpenRouter key in Settings, and Claude
  Code, Codex CLI, GitHub Copilot CLI, Aider, Qwen Code, Goose, Pi, Oh My Pi and
  Kimi Code CLI start with any OpenRouter model that can use tools. The start menu offers the
  week's top 20 from OpenRouter's ranking, refreshed by itself, and a search through all the
  others. The key stays in your system's keychain. Settings > Providers lists which agent can use
  OpenRouter, Ollama, LM Studio, Llama, Strata, Unsloth and Magnitude, and why not where it cannot.
- **Sessions you recognize.** The sidebar groups sessions by program or by project folder. A session
  leads with its project folder instead of your first prompt, names you give stay, and a small
  pill shows the model it runs. Each row shows its state, folder and branch, and its CPU, memory and GPU
  use in aligned columns. Hovering a row shows that session's last lines in their colors without
  switching to it.
- **A terminal that feels like an editor.** A click in the prompt line moves the cursor there without
  taking the agent's grey suggestion, Backspace or Delete removes marked text, also across the rows
  of a long, wrapped prompt, and Shift+Enter starts a new line in an agent's prompt instead of
  sending it. Your last prompt stays visible above an agent's terminal; a click jumps to the line
  you sent it from. Web addresses and existing files and folders in the output open with one click;
  with Shift held, each folder of a path opens on its own.
- **Dictation on your own computer.** Hold the right Ctrl key, speak and let go: the text lands in
  the prompt of the active session. Speech is recognized locally, nothing is sent anywhere. Turn it
  on and pick another key (F8, F9, F10 or Ctrl+Shift+Space) under _Settings > Dictation_.
- **One instruction file for all agents.** Write your rules once in HANGAR.md and Hangar hands them
  to every agent that accepts extra instructions (Claude Code, Codex CLI, Aider), without touching
  your repository. An agent started in a fresh worktree first checks for new upstream commits and
  asks before pulling them.
- **Set up a project in one click.** For a folder without agent instructions, "Set up project"
  writes a HANGAR.md into the project with the check commands Hangar finds (package.json scripts,
  Cargo, Go, Python tools, Makefile targets) and the sub-agents that fit. Hangar hands it to every
  agent after your own HANGAR.md. A preview shows every file first; an existing file is only added
  to when you tick it. The template is a file of its own that you can edit. A HANGAR.md that
  comes with a cloned repository reaches the agents only after you have read it, and again after
  every change.
- **Agent commands in one click.** The session menu and quick access send an agent's own commands
  such as `/compact`, `/clear` or `/model`, and commands that start over ask first. Add your own
  commands to a profile.
- **Queue the next message.** Write your next instruction while an agent works; Hangar sends it as
  soon as the agent is done and holds it back while the agent asks you something.
- **Rescue from usage limits.** When Claude Code's 5-hour or weekly limit is almost used up, a quiet
  bar above the session offers to hand over to another installed agent. Once the limit is reached,
  queue a message that Hangar sends at the reset time; the session shows "Starts at 18:02" until
  then, and you can cancel it.
- **Hand over to another agent.** "Hand over to ..." in the session menu starts another installed
  agent in the same folder and inserts the last request, the changed files and your notes.
- **Partner projects.** Link projects that belong together, such as an app and its website, on
  their project card. "Send to partner" in the session menu pastes a message into the partner
  project's agent session, with a header line naming the sender, and waits until that agent pauses.
- **Agents message each other.** Agents in linked projects can send with `hangar-send <partner>
<text>`. Nothing is pasted on its own: the message waits under the partner's session row until you
  choose Send, Paste only or × to discard it. While the partner still works, the card says so and
  you can cancel.
- **Link sessions.** Ctrl+click running agents in the sidebar (Cmd+click on macOS) and link them; a
  colored bracket holds the group together, labeled with its size and a crown on the lead, and its
  menu sets the lead or pauses the group. They message each other with `hangar-send` until you
  unlink them. Linked sessions link further: select a group's member with other sessions to add
  them, or members of two groups to merge both into one. A lead hands out tasks and collects the
  results, waiting messages sit in one line with "Send all", the group history shows every message,
  a template can link its sessions as soon as they start, and groups come back after a restart once
  you agree. Messages are only sent with Enter when the target agent is idle, never into a question
  or a permission dialog.
- **One line per session.** From _View > Lines per session_ or a right-click on a group, every
  session sits on one close line, so fifteen sessions fit at a glance. Turning it off brings back
  your layout.
- **Side by side.** Show two, three or four sessions at once, side by side or two stacked, arrange
  them by dragging and resize them by dragging the lines between them. Drag a session to the edge
  of a pane to split it there; Hangar previews the split while you drag.
- **Quick access.** Ctrl+Shift+P finds sessions, programs, projects, files, the text of your notes,
  recent commits, settings and every menu command; Ctrl+Shift+S searches the output of all sessions and Ctrl+Shift+M shows them all as
  live tiles. No shortcut collides with the shells and agents themselves.
- **Search closed sessions too.** When a session closes or its program ends, Hangar keeps its
  text, so Ctrl+Shift+S also finds what an agent printed yesterday, under _Closed_ with the
  session's name, folder and date. A hit opens the history to read, with _Reopen session_ in the
  same folder. The text stays on this device for 30 days (2 MB per session, 100 MB in all),
  recognized keys and tokens are masked before it is stored, and _Settings > General > Privacy_
  switches it off or deletes it.
- **Workspace templates.** Save the running sessions as a template and start the whole set again
  with one click.
- **Profiles as files.** Programs, arguments, working folders and environment variables are plain
  configuration. Secret variables are stored in the operating system's credential store, never in
  a file.

### Staying in control

- **Never miss a question.** The sidebar shows at a glance which agent is working, which one is done
  and which one asks you something, with a colored edge and a small icon on every row. An optional
  sound, a desktop notification, a push to your phone (ntfy or Pushover) and a badge on the taskbar
  icon add to it, all of them quiet during the hours you choose.
- **Where was I?** A test light on the session row shows the last test run: green, or red with the
  number of failures. "Where was I?" names your last task, an open question and the last test run,
  also after Hangar restarts.
- **Hear who is waiting.** Hangar can read aloud which session is waiting and what it asks; with
  dictation that is hands free (Settings > Notifications).
- **What changed when it is done.** When an agent finishes, a short notice names how many files it
  changed and opens them in one click. A local dev server an agent starts shows as a globe on its
  row that opens it in the browser.
- **Load at a glance.** A one-row bar shows the machine's CPU, memory and GPU load as small live
  graphs with the memory in use, and every session row shows its own CPU, memory and, when it uses
  the GPU, GPU load and memory (per session on Windows and on Linux with AMD or Intel graphics,
  the machine's GPU only on macOS); a mark flags a session that keeps a whole core busy or holds
  a lot of memory.
- **Hangar's status line.** Claude Code, Qwen Code and Codex CLI show Hangar's status line under their
  prompt: model and effort, folder, branch and pull request on the first line; context, cache,
  changed lines, cost, run time and the 5 hour and 7 day limits on the second. It drops the least
  important parts when the terminal is narrow. Other agents get a slim Hangar bar above the
  terminal with their model, folder, branch, context, cost and run time.
- **Context and speed at a glance.** Claude Code sessions show how full their context window is right
  in their row, for example `12 % · 123k / 1M`, and how fast Claude Code writes, such as `84 tok/s`:
  live while it works, then the last value stays, slightly dimmed. From 80 % a compact button on
  the row sends the agent's compact command.
- **Data flow on the tree lines.** If you like, light flows along the sidebar's lines to every
  working session, at the pace of its output, with its rate beside it. Choose the style and how
  much it shows under _Settings > Appearance_.
- **How long it waits.** When a session has waited for you longer than the time you set (10 minutes
  by default), its row says for how long and its dot pulses softly.
- **A hint when nothing moves.** When a working agent has shown nothing new for a while, its row
  says so quietly, and the session menu offers its last lines and Ctrl+C. No sound, no alarm.
- **Your colors for every state.** Working, done, waiting and paused each get their own color, pulse
  strength and pulse duration, previewed live in the settings.
- **Costs at a glance.** Tokens and estimated costs per session and per day for Claude Code, in the
  peek, as a "Cost" element in the row, per link group and under _Tools > Costs_, with an optional
  daily budget that warns you early (at 80 % unless you choose otherwise) and once when it is reached.
- **Yesterday at a glance.** On the first start of a day a quiet notice sums up yesterday: projects,
  time and commits, with three lines per project on request.
- **Keys stay out of messages and commits.** Messages between agents, commits and pastes that seem to
  hold an API key, a token or a private key stop and ask you first; Hangar names only the place and
  the kind, never the value.
- **Back after a crash.** After a crash Hangar tells you how many sessions are back and which had to
  start without their conversation; the scrollback is saved every 10 seconds.
- **What did the agent see?** For Claude Code the session menu lists the files, commands and web
  pages that went to its provider, with recognizable secrets marked.
- **Approvals Hangar can see.** Claude Code's hooks tell Hangar when a session waits for your
  approval, also in private sessions, so the row shows it and nothing presses Enter for you.
- **Watch sub-agents work.** The sub-agents of a Claude Code session appear as a tree below it, each
  with what it does right now, its run time and its tokens, and a red dot with a number right next
  to the session's title counts the ones still running, also while the tree is collapsed. One click shows a sub-agent beside the
  terminal the way Claude Code itself does, with recognizable keys and passwords masked; drag the
  line between them to give either side more room, and close finished ones with one click.
- **Your crew beside the terminal.** Running sub-agents stand in a column next to the agent's
  terminal as compact cards: portrait, run time, the files they touched and, in words, what they do
  right now; the frame shows their state, tokens and cost wait in the tooltip.
  Whoever waits for you comes first with "View"; finished ones say their result and leave after a
  minute. _Settings > Sub-agents_ offers figures, cards or rows, the side of the terminal and a
  calm look with just a state dot. A narrow window shows a strip of faces instead, and the session
  menu shows or hides the crew.

### Sub-agents

- **Fifteen sub-agents ready to work.** Hangar ships its own crew for Claude Code and Codex CLI:
  hangar-backend, hangar-frontend, hangar-tester, hangar-security, hangar-developer,
  hangar-manager, hangar-researcher, hangar-sysadmin, hangar-marketing, hangar-sales,
  hangar-social-media, hangar-finance, hangar-contracts, hangar-n8n and hangar-comfyui. Switch
  them off in the settings if you don't want them.
- **Your sub-agents in one place.** _Settings > Sub-agents_ separates Hangar's sub-agents from your
  own Claude Code agents (from `~/.claude/agents` and your projects) and Codex CLI's agent files,
  shown as cards or as a table; one click opens an agent's model and figure. Add a new one by
  pasting it or from a file; Hangar never replaces a file unasked.
- **A figure for every Hangar agent.** Each of Hangar's sub-agents wears a whole figure: one of 41
  bundled ones or your own image, also animated. Agents that are not Hangar's, your own or built-in
  ones such as Explore, stand on the stage and under their session as drawn visitors with a name
  badge. A session
  started as a sub-agent wears its figure in the sidebar, and the crew column shows it while the
  sub-agent works.
- **Start as an agent.** Quick access starts a Claude Code session as one of your sub-agents
  (`claude --agent`).
- **Models per agent and per program.** Pick the model of each sub-agent (Opus, Sonnet, Haiku, Fable
  or a model id for Claude Code; a model and reasoning effort for Codex CLI) and a default model for
  all sub-agents of a program, which Hangar sets for every session it starts.
- **The same crew in every agent.** Hangar provides your Claude Code sub-agents to Codex CLI, GitHub
  Copilot CLI, OpenCode 2 and Gemini CLI as well, so they all work with the same team; switch each
  program off in the settings. A file of yours with the same name is kept as a `.bak`, and in
  projects only files Git does not track are replaced.
- **Skills in one place.** _Settings > Skills_ lists the skills on your computer, one line each with
  the agents that read it and one switch, sorted into groups of your own.
- **A gallery from the community.** Browse profiles, sub-agents and skills others share. Hangar shows
  the whole content before it adds anything and never overwrites a file of yours; signed in, you can
  share your own, and every entry is reviewed before it appears.
- **Session reports.** Export a Claude Code session as a Markdown report with its prompts, the
  agent's answers, one line per tool call, sub-agent runs with their tokens, the open changes and
  the commits made meanwhile.
- **A daily review.** See what your sessions worked on each day, per project, with times, commits
  and changed files, built from a local work log that never stores terminal content or prompts.
  Copy it as Markdown or save it as a note.

### Changes and files

- **Go back in time.** The timeline in the Changes tab quietly saves your files after each agent
  step, outside your repository. Click a step to see its changes and go back to any saved state; the
  current state is saved first.
- **Review and commit in place.** The Changes tab lists the files a session changed, collapsed for an
  overview, and the recent commits. Stage, unstage or discard a file or everything at once, write a
  commit or ask the agent for a message, and click a diff line to send the agent a comment about it.
- **The Second Brain.** Your project as a living map of its files and notes: search it, see what
  changed today, follow what the agents edit and pass a file on to a session. Fourteen shapes, from
  galaxy to city, carry the names of your folders and move calmly, and nine designs, such as Neon or
  Aurora, combine freely.
- **The project as a tree.** The Files tab shows the session's folder like an editor's explorer:
  filter it with ranked, highlighted matches, insert or drag a path into a terminal in the form its
  program reads (an @ mention for agents, a quoted path for PowerShell, cmd, Git Bash and WSL), see
  which files a teammate or another of your sessions is changing, and switch on an activity map of
  where the agents worked.
- **A file viewer that keeps up.** Files open in their own window with syntax colors, a Markdown
  preview, images, a comparison with the last commit, and a live refresh while an agent edits them.
- **Back up with Hangar Drive.** With [Hangar Drive](https://github.com/feoren/hangar-drive)
  installed, the Hangar Drive logo in a session row hands the project folder to it in one click;
  Hangar Drive asks before it syncs anything, and a check on the logo shows which projects are
  backed up. _Settings > Appearance_ picks where the logo sits.

### Parallel work without collisions

- **Private or team sessions.** A private session runs right in your folder. A team session gets its
  own Git worktree, is visible to your team, and Hangar's agent gate asks before the agent edits a
  file another session is working on. Claude Code, Codex CLI, OpenCode 1 and 2, Pi, GitHub Copilot CLI,
  Cursor CLI, Gemini CLI, Qwen Code, Droid, Mistral Vibe, Crush, Oh My Pi, Kode CLI, Goose, OpenClaw
  and Cline CLI can run as team sessions, and Kimi Code once you switch on its entry
  under _Settings > Security_ (Hangar then keeps one marked hook in your Kimi configuration). Team
  sessions are part of the Team plan.
- **Remembered answers.** Tell the gate "always" or "never" for a file or folder of a project, and it
  answers for you from then on, with a visible log.
- **A guard for risky commands.** In team sessions the gate also asks before a shell command such
  as a force push, a hard reset, a forced clean or a recursive delete outside the project. The
  rules live in a plain file you can edit. It is a safety net against mistakes, not a sandbox.
- **Worktree cleanup.** One dialog lists the worktrees Hangar created with their state and size and
  removes the safe ones. A worktree with changes, ignored files or unmerged commits stays.
- **From issue to pull request.** With the [GitHub CLI](https://cli.github.com/) signed in, pick
  an open issue of your repository and Hangar starts an agent in a worktree with a branch for it,
  after showing you the first prompt, which marks the issue's text as someone else's. Once the
  branch has commits, "Create pull request" in the session menu or the Changes tab suggests a
  title and text; Hangar pushes the branch only when you click, never with a force push.
- **Overlap warnings.** Hangar notices when two sessions change the same file or even the same
  lines, also across worktrees of the same repository.
- **The agent arena.** Give one task to two to four agents, each in its own worktree from the same
  commit. Compare changed files, lines, time and the result of your test command, then take over
  the winner's changes into your project folder, uncommitted.

### Notes

- **Notes beside the terminal.** Write notes per project or in general, capture a quick note with one
  shortcut, or send selected terminal text straight into a note. A Private | Shared switch keeps your
  own notes apart from the team's.
- **Shared, encrypted notes.** Turn on shared notes for a project and they live encrypted in the
  repository, so they travel with your commits. A recovery code makes sure they can always be
  opened again.
- **Notes for the whole team.** In a team project an owner or admin turns shared notes on, and
  every member gets the key through the team, without a code.
- **A panel you can detach.** Notes, Changes and Files share a side panel that one switch in the bar
  above the terminal slides open and closed, and that can live in its own window on a second screen.
- **Works with Hangar Note.** With [Hangar Note](https://github.com/feoren/hangar-note) installed,
  the notes panel becomes its companion: one click opens a note in Hangar Note, and you can still
  drag a note into a terminal. Its logo beside a session starts a new note in the project folder,
  the notes menu opens a note or the whole folder there, and "Add to notes" goes straight into it. Both apps edit your notes at
  the same time; if a note changed elsewhere, Hangar asks instead of overwriting it. Hangar Note
  sees your running sessions and can send text into one: it waits as a card until you paste it,
  never with Enter. Settings > Updates presents the whole Hangar family.

### Teams

Team features need the Team plan; the free plan is for one person. See
[pricing](https://hangar.feoren.com/pricing).

- **The Team window.** It opens on what you need, without tabs: who is here, what each person works
  on with which agents and files, the tasks you reserve so nobody works on the same thing twice,
  and on top whatever waits for your answer, such as a request to hand a task over. Sharing,
  invitations, repositories and devices sit behind "Manage". Devices join only after confirmation,
  and everything shared is end-to-end encrypted. Your profile picture from your Hangar account
  shows in the sidebar.
- **Team decisions.** Record what the team decided and why, in two short fields. Claude Code reads
  the decisions on its own, and "Send to session" pastes one into any other agent.
- **Teammates beside your work.** The file tree shows which files their agents are changing, with
  their avatar and since when.

### Terminal and comfort

- **A complete terminal.** Truecolor, hyperlinks, bracketed paste, search in the history and
  export of a session.
- **Paste screenshots.** Copy a screenshot and press Ctrl+V: Hangar saves the image and pastes its
  path, so the agent can attach it.
- **Snippets and broadcast.** Reusable text snippets with variables such as `{{file}}`,
  `{{branch}}`, `{{selection}}` and `{{diff}}`, saved from selected terminal text with a right click.
  Ctrl+Shift+E shows all of them with search and the whole text beside the list; name them, pin the
  important ones, and the ones you use most come first. A gap such as `{{?Topic}}` is asked for
  first, and Ctrl+Enter sends right away. One message also goes to several sessions at once.
- **Your look.** Twelve themes and five accent colors for the window, fourteen terminal color
  schemes, each in light and dark and readable in both, and seven bundled coding fonts. Switch
  between light and dark with one click.
- **Your own session row.** Under Appearance you arrange the parts of every session row yourself:
  drag them into place, pick a form for each and hide what you don't need. Fifteen templates give
  you a head start, previewed live.
- **Easy on the battery.** On battery Hangar polls less often and holds its animations still; a
  small leaf in the system bar shows that saving is on (Windows and Linux).
- **The same setup on every computer.** Signed in, you can keep profiles, your own sub-agents and
  your appearance settings the same on all your computers, end-to-end encrypted. Keys, notes and
  sessions never travel.
- **Twelve languages.** The interface speaks English, German, Spanish, French, Italian, Portuguese,
  Polish, Russian, Turkish, Greek, Japanese and Chinese.
- **Always up to date.** Hangar updates itself with signed updates; the .deb and .rpm on Linux ask for
  the administrator password first. It looks for new versions of
  your agents every 30 minutes and whenever you return to the window, and offers the update right
  away; programs from the Microsoft Store are left to the Store.
- **Website one click away.** A globe next to "Buy me a coffee" opens Hangar's website; a green dot
  on it shows whether the site is reachable, checked every 5 minutes.
- **Open-source licenses in the app.** _Settings > Updates > Open-source licenses_ lists the
  license and copyright notice of every part Hangar ships, with a search.
- **Dialogs your size.** Drag any dialog larger or smaller by its edges and corners; it remembers
  its size, and a double-click on the edge resets it.
- **One window.** Starting Hangar a second time brings the running window to the front instead of
  opening another one.

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/images/hangar-model-menu-light.png">
        <img alt="New session with the model list of Claude Code open, grouped by provider in colors: quick picks, the cloud models Fable, Opus, Sonnet and Haiku, then the local models of Ollama, LM Studio and Magnitude. Each local model shows its size and speed on the left and a memory bar on the right: qwen3-coder:30b is loaded with 18.9 GB VRAM, Qwen3 Coder Next needs about 24 GB VRAM and 25.5 GB RAM, GLM 4.5 Air about 22.1 GB VRAM, 22.4 GB RAM and 28.9 GB SSD" src="docs/images/hangar-model-menu-dark.png">
      </picture>
      <br><sub>Cloud and local models in one menu; the bar shows how much of a model goes to VRAM, RAM and SSD.</sub>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/images/hangar-local-models-light.png">
        <img alt="The dialog Add a model to Ollama with tabs for LM Studio and Magnitude: a table of popular models on Hugging Face with the columns Model, Speed, Memory and Download and an Install button per row, Running on the one being downloaded. Other sizes of Qwen3 Coder 30B A3B Instruct are unfolded, and below a download of Qwen3 Coder 8B Instruct stands at 62 % of 6.3 GB with 52 s left" src="docs/images/hangar-local-models-dark.png">
      </picture>
      <br><sub>Find a model on Hugging Face, see whether your PC can run it, and install it in Ollama, LM Studio or Magnitude.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/images/hangar-server-menu-light.png">
        <img alt="The menu of the Ollama badge in the top bar: Ollama is running with 5 models, each with its memory bar, qwen3-coder:30b is loaded; below are Find and install models and Settings. The badges beside it belong to LM Studio, Llama, Strata, Unsloth and Magnitude" src="docs/images/hangar-server-menu-dark.png">
      </picture>
      <br><sub>Six local model servers at the top: see their models, start one that is off, find new models.</sub>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/images/hangar-crew-light.png">
        <img alt="The crew beside the terminal of the session Webhooks, with a portrait for each sub-agent: hangar-backend stands first with a yellow frame, says I need your OK and offers View; hangar-frontend, hangar-tester and hangar-researcher work, with their current step and files; hangar-manager is done and reports that the plan holds. Above the terminal a question asks whether Webhooks may change src/cart/total.ts, which Cart rounding is changing too" src="docs/images/hangar-crew-dark.png">
      </picture>
      <br><sub>Every sub-agent has a face; the frame shows its state, and whoever waits for you comes first.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/images/hangar-second-brain-light.png">
        <img alt="The Second Brain of acme-shop as a city: files and notes are buildings in districts named src, docs, notes, tests, scripts and .github, and green lines lead from the working session to its files. The footer counts 54 files, 17 notes and 44 connections, 5 of them changed today" src="docs/images/hangar-second-brain-dark.png">
      </picture>
      <br><sub>The Second Brain shows your project as a living map; here as a city with its folders by name.</sub>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/images/hangar-gallery-light.png">
        <img alt="The community gallery on the tab Discover: a search, filters for programs, sub-agents and skills, and six entries with description, author and version; release-notes is marked Taken, sql-migration-checker Newer version" src="docs/images/hangar-gallery-dark.png">
      </picture>
      <br><sub>Take over programs, sub-agents and skills from the community, or share your own.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/images/hangar-agent-seen-light.png">
        <img alt="The dialog What did the agent see? for the session Webhooks: under Needs a look it warns that a Stripe secret key from .env.local was sent; below are the files the agent changed, read or searched, the commands it ran, a web page and a web search" src="docs/images/hangar-agent-seen-dark.png">
      </picture>
      <br><sub>See what an agent read, ran and looked up, with a warning when a secret was sent.</sub>
    </td>
  </tr>
</table>

## The Hangar family

Hangar is at the center, alongside apps for notes, files and backups and a server of your own for
teams. Hangar, Hangar Note, Hangar Drive and Hangar Backup are open source (MIT), Hangar Server is
source-available (Elastic License 2.0). Hangar Backup is at an early stage and has no release yet;
the others are in beta.

| Product                                                      | What it does                                                                                                                                                                                                                                                                                                                                                     | Platforms                                      |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **Hangar** (this repository)                                 | Run AI coding agents in parallel and as a team, all in one window.                                                                                                                                                                                                                                                                                               | Windows, Linux                                 |
| **[Hangar Note](https://github.com/feoren/hangar-note)**     | Your Hangar notes in an app of their own and as sticky notes on the desktop, with encrypted project notes for you alone or your whole team.                                                                                                                                                                                                                      | Windows 10 and 11                              |
| **[Hangar Drive](https://github.com/feoren/hangar-drive)**   | Keeps your folders the same on all your computers, end-to-end encrypted, through a server you run yourself, which also keeps every version as a backup.                                                                                                                                                                                                          | Windows 10 and 11                              |
| **[Hangar Backup](https://github.com/feoren/hangar-backup)** | Backups of Windows, Linux and macOS computers to your own server in Docker. Full, incremental and differential backups with AES-encrypted storage and deduplication, restore of whole folders or single files from the web interface. A small agent on each computer is added in one step from the browser, keeps its own schedule and resumes interrupted runs. | Windows, Linux, macOS (agent), Docker (server) |
| **[Hangar Server](https://github.com/feoren/hangar-server)** | Your team's own server, end-to-end encrypted and installed with one command. Free for one person, teams need a license.                                                                                                                                                                                                                                          | Linux (Docker or native), x86_64 and ARM64     |

## Getting started

1. **Install.** Get it from the [latest release](https://github.com/feoren/hangar/releases/latest).
   - **Windows:** download **`Hangar-Setup.exe`** and run it. It installs for your user only,
     without administrator rights.
   - **Linux (x64):** take the package of your distribution from the table. From 0.23.0 on, Hangar
     offers new versions of every format itself; a `.deb` of 0.22.0 or older has to be replaced by
     hand once more.

     | Distribution                                              | File            | Install                                                   | Update                                     |
     | --------------------------------------------------------- | --------------- | --------------------------------------------------------- | ------------------------------------------ |
     | Ubuntu 22.04+, Debian 12+, Linux Mint 21+, Pop!_OS 22.04+ | **`.deb`**      | `sudo apt install ./Hangar_*.deb`                         | in Hangar, with the administrator password |
     | Fedora                                                    | **`.rpm`**      | `sudo dnf install ./Hangar_*.rpm`                         | in Hangar, with the administrator password |
     | openSUSE                                                  | **`.rpm`**      | `sudo zypper install --allow-unsigned-rpm ./Hangar_*.rpm` | in Hangar, with the administrator password |
     | Arch, Manjaro and everything else with glibc 2.39+        | **`.AppImage`** | `chmod +x Hangar_*.AppImage`, then start it               | in Hangar, without a password              |

     The `.rpm` carries no signature of its own; `SHA256SUMS.txt` in the release lists the
     checksums of every file.
2. **Start an agent.** Pick a project folder under _New session_, choose _Private_ or _Team_ and
   click an agent. Hangar lists every agent it finds on your machine, with its version; under
   _Team_ it lists only the agents that can run as team sessions.
3. **Bring in your team** (optional, Team plan). Click _Sign in_ at the bottom of the sidebar,
   confirm the code in your browser, then _Connect_ the project. Teammates who join the same project
   see each other in the Team window.

Ctrl+Shift+P opens quick access (sessions, files, commits, settings and every menu command),
Ctrl+Shift+S searches the output of all sessions, Ctrl+Shift+M shows all sessions as live tiles,
Ctrl+Shift+H shows the home view, Ctrl+Shift+N opens a quick note and Ctrl+, the settings.

## Teams and privacy

Your code never leaves Git: Hangar shares what the agents are doing, not what they write.

**Teams need the Team plan.** The app is free and open source, and the free plan is for one person,
for private use. Working together as a team needs the Team plan, or a license on your own server.
Teams that already exist keep their members. See
[pricing](https://hangar.feoren.com/pricing).

| Your team sees                                            | Your team never sees                        |
| --------------------------------------------------------- | ------------------------------------------- |
| Your display name                                         | File contents and diffs                     |
| For sessions in folders you share: agent, title and state | Your e-mail address                         |
| The files those sessions change, with line numbers        | Your keys, tokens and environment variables |
| The tasks you reserve                                     | Anything from folders you do not share      |

- **End-to-end encrypted.** Everything shared with the team is encrypted on your device. The team
  server stores and forwards it but cannot read it.
- **Devices are confirmed.** A new device joins only after a teammate (or your own other device)
  compares a safety number and confirms it.
- **You choose what is shared.** Sharing is switched on per project and per folder, and Hangar
  works on your own without an account.
- **Your own server.** Run the source-available [Hangar Server](https://github.com/feoren/hangar-server)
  yourself and enter its address in _Settings > Account_; _Test connection_ checks it step by step.
  Without a license it serves one person; teams on your own server need a license from the
  [pricing](https://hangar.feoren.com/pricing) page.
- **Shared notes stay in the repository**, encrypted per file, so the team server is not involved
  at all.

### Anonymous usage statistics (optional)

Hangar asks once whether it may send a small anonymous report per day. It is **off until you say
yes**, and you can switch it off at any time in _Settings > General > Privacy_; switching it off
deletes what was counted so far.

- **What it contains:** the app version, the operating system and language, which agents and
  shells were started and for how long, how many sessions were private or team sessions, a few
  settings (theme, color scheme, font), how often some features were used, and whether you are
  signed in with how many shared projects. Every value comes from a fixed list. The font size and
  the number of shared projects are only sent in steps (font size 10, 13, 16 or 20; projects 0, 1,
  2, 5 or 10), so an unusual value does not make your installation stand out.
- **What it never contains:** no installation ID, no project or person names, paths, folders, file
  names, commands, prompts, file contents or account data.
- **How:** at most one report per day, sent by the app itself to the official Hangar website only,
  never to a self-hosted team server. Development builds never send.

Every field is listed at [hangar.feoren.com/telemetry](https://hangar.feoren.com/telemetry).

## Requirements

|                  |                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operating system | Windows 10 version 1809 or later, or Windows 11 (x64). Linux x64 with glibc 2.35 or later (Ubuntu 22.04 or later, Debian 12 or later, current Fedora, openSUSE and Arch). macOS is planned. |
| Agents           | Install the agent CLIs you want to use (Claude Code, Codex CLI, Gemini CLI, Aider, ...) with your own accounts. Hangar finds them on your `PATH`.                                           |
| Git              | Needed for team sessions (worktrees), change tracking, commits and shared notes.                                                                                                            |
| Team features    | A Hangar account with the Team plan. The account is created in the browser when you sign in; the free plan is for one person.                                                               |

## FAQ

**Does Hangar need its own API key or send my code to a model?**
No. Hangar has no model of its own. Each agent uses its own account and talks to its own provider,
exactly as it does in any other terminal.

**What does it cost?**
The desktop app is free and open source under the MIT license, and so is everything you do alone.
The free plan is for one person, for private use. Teams need the Team plan, and a self-hosted
Hangar Server needs a license for teams. Prices are on the
[pricing page](https://hangar.feoren.com/pricing).

**Why does Windows show a SmartScreen warning when I install?**
The installer is not yet signed with a code signing certificate, so Windows does not know it. Choose
_More info_ and _Run anyway_. Updates inside Hangar are always signed and verified.

**Can I use Hangar alone?**
Yes. Without an account and without a plan everything works except what needs one by nature: team
sessions and the Team window, keeping your setup the same on several computers and sharing in the
gallery.

**Where are my settings and notes?**
In your user profile (`%APPDATA%` and `%LOCALAPPDATA%`), except shared notes, which live encrypted
in the project's `.hangar/notes` folder.

## Build from source

You need [Git](https://git-scm.com), [Rust](https://rustup.rs) (stable),
[Node.js](https://nodejs.org) 22 or later, [pnpm](https://pnpm.io) and the
[Tauri 2 prerequisites](https://tauri.app/start/prerequisites/) for Windows (Microsoft C++ Build
Tools and WebView2, which Windows 11 already includes).

```sh
git clone https://github.com/feoren/hangar.git
cd hangar
pnpm install

# Run in development mode with hot reload
pnpm tauri dev

# Build your own installer
pnpm tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

The installer lands in `src-tauri/target/release/bundle/nsis/`. A build of your own is not signed
with the project's update key, so it does not receive automatic updates; install official releases
to get them. Development builds can run next to an installed Hangar.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the
check suite, the guidelines and the sign-off (DCO), [`docs/wiki`](docs/wiki/index.md)
records how things work and why.
Please report security issues privately as described in [SECURITY.md](SECURITY.md).

## Support

Hangar is free and made in spare time, without investors, ads or tracking. If it saves you
time, you can [buy me a coffee](https://buymeacoffee.com/feoren). Thank you!

## License

The desktop app is licensed under the [MIT License](LICENSE). The name Hangar and the logo are
not part of that license: forks need their own name, see [TRADEMARKS.md](TRADEMARKS.md). The
bundled agent icons are monograms drawn for Hangar; their trademark notes are in
[`src/assets/agent-icons/NOTICE.md`](src/assets/agent-icons/NOTICE.md). The Ollama and LM Studio
marks come from Simple Icons (CC0), those of Llama and Strata from their MIT-licensed
repositories, and those of Unsloth and Magnitude are plain letters drawn for Hangar, see
[`src/assets/local-llm/NOTICE.md`](src/assets/local-llm/NOTICE.md), and the sub-agent figures
are not under the MIT License: they were made privately for Hangar, all rights reserved. Their
origin and terms are in [`src/assets/sub-agents/NOTICE.md`](src/assets/sub-agents/NOTICE.md) and
[`src/assets/sub-agents-animated/NOTICE.md`](src/assets/sub-agents-animated/NOTICE.md). The
bundled fonts carry their licenses next to them in `src/assets/fonts/`. The color schemes carry
Hangar's own names; the palettes they are adapted from, with sources, licenses and trademark
notes, are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md), together with the
licenses and copyright notices of every Rust crate, npm package and font the app ships. The app
shows the same file under **Settings > Updates > Open-source licenses**, and every installer
carries it.
