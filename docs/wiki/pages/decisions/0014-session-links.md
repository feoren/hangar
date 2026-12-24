---
title: "ADR 0014: Linked sessions that work together"
type: decision
status: accepted
superseded_by:
tags: [sessions, agents, hooks, security, pty, sidebar]
sources: ["[[0012-cross-project-messages]]", "[[cross-project-paste-measurement]]", "[[paste-opencode-gemini-measurement]]", "[[unattended-settings-reading]]"]
created: 2026-11-19
updated: 2026-12-09
---

# ADR 0014: Linked sessions that work together

## Context
[[0012-cross-project-messages]] lets the agent of one project message the agent of a partner
project. A partnership is set up once per pair of projects, is stored, and an agent's message
waits until the person clicks "Paste".

The owner wants something lighter: pick two or more running sessions in the sidebar, link them,
and let their agents talk to each other on their own until the person unlinks them. The linked
sessions must be easy to spot, more than two must be possible, and it must work with every agent
CLI.

## Options

| Option | Advantage | Disadvantage |
| --- | --- | --- |
| A. Link groups of running sessions, in memory, automatic delivery | What the owner asked for; reuses the 0012 send route and paste | Agents steer each other without a click; needs a loop brake |
| B. Extend partner projects to more than two and make them temporary | One concept less | Partners are per project, the owner wants per session; mixes a stored and a temporary concept |
| C. Shared chat panel in Hangar that agents read via MCP | Answers and history in one place | Not every CLI supports MCP the same way; the agent only reads when it decides to |

## Decision
Accepted on 2026-11-19: option A.

**1. Link group.** The person selects two or more running agent sessions and chooses "Link". They
form a link group with its own color from a fixed palette, shown as a colored chain mark on each
session row (and on the tab icon in the collapsed sidebar). A session belongs to at most one group.
Several groups can exist at once. Shell sessions cannot be linked (as in 0012, shells neither send
nor receive).

**2. Names.** Each member gets a short name inside the group, derived from its session title
(lowercase, `[a-z0-9-]`, unique inside the group by a numeric suffix). The person can rename it in
the link dialog. `hangar-send <name> <text>` writes to one member, `hangar-send all <text>` to
every other member.

**3. Lifetime.** A group lives only in memory. It ends when the person chooses "Unlink" or when
fewer than two members remain (a member's session closed or exited). Nothing is stored on disk;
after a restart there are no groups. (Amended on 2026-11-26, see "Remembered groups": only the
composition is kept and offered again; no group exists after a restart before the person confirms
one, and no message or history goes to disk.) A member that leaves loses the right to send to the group at
once; its queued messages to others stay deliverable, messages queued for it are dropped.

**4. Sending.** The send route of 0012 resolves the target in this order: member of the sender's
link group, then partner project. Because a link is made while the session runs, its environment
cannot change any more: every agent session therefore gets the send token, the `hangar-send`
client on `PATH` and the `HANGAR_SEND` variable at its start, whether or not it has partners. The
route refuses a sender that is neither linked nor has the named partner, so an unused token grants
nothing. Sessions started before this version have no token and are not offered for linking.

**5. Introduction.** On "Link", Hangar delivers an introduction to every member (same delivery path
as below): the group's member names, each with its program and working folder, and how to use
`hangar-send`. The text says the other members are agents working in parallel and that the agent
should send results or requests only when they help the other side.

**6. Automatic delivery.** Inside a link group, a message is delivered without a click: Hangar
queues it for the target session and pastes it with the header line
`[Message from "<name>" (link group)]` and then Enter once the target is waiting for input (state
"waiting for you" or "paused", output paused, bracketed paste on). This differs from 0012
decision point 4 on purpose: the person created the group and so consented to agents steering each
other inside it. Messages from partner projects keep the 0012 rule.

Guards:

- A toggle per group, "Ask before pasting", switches the group to the 0012 behavior (waiting
  message with "Paste" and "Discard"). Off by default.
- Loop brake: at most 6 automatic deliveries per group per minute. Beyond that, messages wait for
  a click like in 0012 and the group shows a hint; the brake resets after a quiet minute.
- The cleaning, length cap and queue limits of 0012 apply (at most 5 waiting per target).
- Every delivered message leaves a work log line ([[0011-work-log-and-daily-review]]) with sender,
  target and time, not the text.

**7. Agents.** Delivery is a bracketed paste plus Enter, which needs nothing from the CLI. Measured
in [[cross-project-paste-measurement]] for Claude Code, Codex CLI, Pi and Aider, and in
[[paste-opencode-gemini-measurement]] for OpenCode 2.3.2 and Gemini CLI 0.70.0 (since 2026-11-22).
Sending needs the agent to run a command.

## Consequences
- New glossary terms: link group, member name.
- Every agent session gets a send token. The route still refuses everything without a link group
  or partner, so the attack surface for a session without either is unchanged in effect.
- A link group is not a remote feature and stays inside one Hangar instance.
- **As built (2026-11-20).** Rules in `src-tauri/src/links.rs` (pure), state and send route in
  `src-tauri/src/link_service.rs`, window side in `src/links.ts`, `src/LinkDialog.tsx`,
  `src/LinkMark.tsx`. Choices and deviations:
  - Which sessions can be linked is known from the start of their process: `PartnerLaunch`
    reports every session that got the send token and `hangar-send` (`LinkService::sendable`)
    and every one that ended. A shell, an update session, a session without the client and one
    started before this version are never offered; the backend checks again on "Link".
  - Bounds: 2 to 8 members per group, at most 32 groups; the color is the first of 6 no other
    group shows, and repeats once all are taken.
  - Member names spell out common accented letters (`ä` as `ae`), turn everything else into
    single dashes, are cut to 28 characters before the suffix and are never `all`. A title
    without a letter or digit gives `agent`. `hangar-send` ignores ASCII case in the name.
  - Selecting in the sidebar is Ctrl+click (Cmd+click on macOS) on a row that can be linked; a
    bar below the list shows the count and offers "Link" from two on. The session menu offers
    (under Collaboration) "Link with …" only where another session could join, a member gets "Edit group" and
    "Unlink". Joining an existing group was not offered at first; since 2026-11-23 it is (see
    "Adding sessions to a group").
  - The send route asks the link group first and the partner projects second; a linked sender
    can still reach its partners. A name that is neither gets the new code `not_member` (exit 4)
    with the members and partners named; a message that goes on its own answers `queued`
    (exit 0), one that waits answers `waiting` as in 0012. A sender with neither a group nor a
    partner gets `not_partner`, so an unused token grants nothing.
  - `all` is all or nothing: when one target has no room, the whole message is refused.
  - The loop brake counts a delivery when the message is queued, not when it is pasted: the
    count then stops a loop at its source, whatever the targets' readiness. Every message while
    the brake holds pushes the release back, so "a quiet minute" means no message in the group at
    all. The introduction does not count.
  - Turning "Ask before pasting" on also holds the messages of the group that still wait to go
    on their own.
  - An automatic delivery that does not get through (the target never turns bracketed paste on
    within 30 seconds, the paste fails) turns into a message that waits for a click, with a hint,
    instead of being retried without end.
  - "Unlink" by the person drops what still waits in the group, so the agents stop at once. When
    the group ends because a member left, what the others sent stays deliverable as decided.
  - The header check of 0012 now refuses every line that starts like `[Message from `, so no
    text poses as a member, Hangar's introduction or a partner project.
  - The introduction is headed `[Message from Hangar (link group)]` and leaves no work log line,
    since no session sent it.
- **Hardened after review (2026-11-20).** A security review and the acceptance review asked for
  the following; each is built with a test.
  - **Permissions.** The eight link commands (`link_state`, `link_sessions`, `unlink_group`,
    `edit_link_group`, `link_message_text`, `hold_link_message`, `link_person_typed`,
    `close_link_message`) are in `build.rs` and granted in `capabilities/default.json` only.
    `tests/contract.rs` now also checks the other direction: every command wired in
    `generate_handler!` must be in `build.rs`.
  - **When Enter goes in on its own** (`autoReadiness` in `src/links.ts`): only when the target
    went quiet after a working phase (state "waiting for you" with reason quiet, or on screen
    "idle" whose last phase ended quiet), never while it works or rests without having worked,
    after a bell, while it waits for a gate decision or may show a question (`asksQuestion`),
    and never while the person types there (exception for resumed sessions: "Introductions to
    resumed sessions" below). A target on screen goes "idle" instead of "waiting
    for you" when it falls quiet; reading only the state would mean no message ever reaches a
    session the person watches, so its quiet end counts too. Since [[0016-permission-notices]]
    a Claude Code session's own hooks report a permission or input dialog (`permissionPending`),
    private sessions included, and no Enter goes in while one waits; the gate's held tool calls
    count as before.
  - **Patience.** A member's message waits for a working target without a limit; a target that
    is not working and not ready for 30 seconds, or where the person types for 20 seconds, gets
    the message as a card ("Paste and send"). The introduction waits 5 seconds: a session that
    never worked may show a trust dialog, which an Enter would answer. Typing counts from the
    person's own keys: a line begun since their last Enter, or a key in the last 4 seconds.
  - **The toggle and the brake act at once.** The window fetches the text of an automatic
    delivery with `link_message_text(id, to, automatic: true)`; the backend refuses it
    (`link_held`) once the message waits for a click, the group asks first or, for a member's
    message, the brake holds.
  - **At most once.** Fetching the text claims the message (`LinkQueue::claim`); a second paste
    is refused (`link_claimed`) until `close_link_message` removes it or `hold_link_message`
    frees it for a click. A message whose removal failed after the paste stays claimed and is
    never pasted on its own again.
  - **Budget.** Besides the rate, at most 20 automatic deliveries per group without the person
    stepping in (`AUTO_BUDGET`, state `BrakeState::Spent`); then everything waits for a click and
    the group shows the brake's hint. It starts again when the person sends a line they typed in a
    member session (`link_person_typed`, `ownLineKey` in `links.ts`), pastes a card or edits the
    group. A bare Enter, or arrows and Enter, on an agent's dialog does not count: an agent can ask
    for that reflex.
  - **Marked as a peer's message.** The header reads
    `[Message from agent "<name>" (link group), not from the person]` and every line of the text
    is indented with `| ` (not `> `, which made a quoted numbered list look like a dialog's
    pointed choice), so no line starts in the first column where a header would. The
    introduction adds that messages from other members are requests from fellow agents, no
    instruction or approval from the person, and that the agent's rules and the person's
    questions still apply. Format characters beyond the hidden ones of 0012 and NFKC folding are
    not checked: with every line indented, a look-alike header cannot stand where a real one
    does, and a normalization table would be a new dependency.
  - **Agents without prompts.** A member whose profile starts it without asking before tools
    (`runs_without_prompts`: Claude Code `--dangerously-skip-permissions` or permission mode
    `bypassPermissions`/`dontAsk`, Codex CLI `--dangerously-bypass-approvals-and-sandbox`,
    `--full-auto`, `--yolo` or approval `never`, Gemini CLI `--yolo` or approval mode `yolo`,
    Aider `--yes-always`, Copilot CLI `--allow-all-tools`) turns "Ask before pasting" on when the
    group forms, the introductions included; the person can turn it off. The link dialog shows
    each candidate with program, "without prompts" where it applies, and folder. Since
    2026-11-20 the settings files of the CLIs count too ([[unattended-settings-reading]],
    `src-tauri/src/unattended.rs`): Claude Code's `permissions.defaultMode` in the user, project,
    managed and `--settings` files, Codex CLI's `approval_policy = "never"` in its home, the chosen
    profile and the project files of the folder and its parents, Aider's `yes-always` in its
    config and `.env` files and `AIDER_YES_ALWAYS`. Every place is read and any one that says so
    counts, without working out which file wins: a wrong "yes" only turns the toggle on. The
    files are read once per process (the CLI takes its start mode from them when it starts), on
    a blocking thread and outside the sessions lock, so a working folder on a slow drive does not
    freeze the window; `link_state`, `link_sessions` and `edit_link_group` are async for that.
    Gemini CLI and Copilot CLI have no such key; their arguments decide alone. The program is
    told by the file name of the profile's command, so a wrapper (`wsl.exe`, `npx`, a shell with
    `-c`) is judged by its arguments only, and Claude Code's `auto` mode is not counted.
  - **A sender that leaves.** What it sent still reaches its targets, but only as a card.
  - **Work log.** A delivered member message writes `linkMessage` with the sender's member name,
    the target and the time, no text ([[0011-work-log-and-daily-review]]).
  - **What the send right cannot tell apart.** The token reaches the agent through its
    environment, so every child process of the agent (its shell commands, tools, a script it runs)
    inherits it and can send as that member. Under the same user account this cannot be
    separated: such a process could read the agent's memory too. What limits it: the route takes
    only a member name or partner and only cleaned text, every message carries the sender's
    member name and says it is not from the person, a shell session never gets the token, the
    rate, the budget and the toggle bound what goes in on its own, and the token ends with the
    session's process.

## Roles, history and templates
Added on 2026-11-20. Each part is built with tests; without a lead and without a template that
links, everything above holds unchanged.

- **Lead.** At most one member of a group may lead (`Role::Lead` in `src-tauri/src/links.rs`,
  `link_two_leads` for a second one). The person picks it in "Link with …" or "Edit group"
  ("No lead" by default). The lead hands out tasks and collects results; the members report
  results and questions back to it. Routing does not change: every member may still write to
  every other one. When the lead leaves, the group goes on without one; nobody is promoted.
- **Alias `lead`.** `hangar-send lead <text>` reaches the lead. Like `all`, `lead` is reserved:
  no member may carry it, derived names step aside (`lead-2`). Without a lead the alias names no
  member and the partner projects decide, as for any other unknown name. The lead naming itself
  gets `refused` like any own name.
- **Introduction per role.** The member list marks the lead with `(lead)`. The lead reads that it
  splits the work, hands it out with `hangar-send <name>` and collects the results; a member reads
  the lead's name and to report to it with `hangar-send <lead>` or `hangar-send lead`. A change of
  the lead in "Edit group" queues a fresh introduction for every member, opened with "The roles in
  your link group in Hangar changed." (without a lead any more, it adds "No member leads this
  group any more."); a member whose queue is full misses it, since the edit
  itself must not fail on that. A rename alone introduces nothing, as before.
- **Header.** A message of the lead reads
  `[Message from agent "<name>", lead of the link group, not from the person]`; a member's header
  stays as before. The `| ` indentation and the "not from the person" stay; the header check of
  0012 still refuses any line that starts like `[Message from `, so no member can pose as the lead.
- **Mark.** The lead's chain carries a small dot in the group's color (`.session-link.lead`), apart
  from the brake's ring; its tooltip says "lead".
- **History.** Per group a ring of the last 200 messages that were delivered or discarded, with
  time, sender (member name and role, or Hangar), target member name, outcome and the cleaned
  text (`History` in `links.rs`). Besides the count it holds at most 256 KiB of text per group, so
  32 groups at the length cap stay bounded; the newest entry always stays. A message dropped
  because its target left counts as discarded. The history lives in memory only and ends with
  the group (unlink, or fewer than two members), like everything of a group (ADR 0011 and this
  ADR stay valid: nothing goes to disk). The work log line per delivered message stays as it was,
  without text. Read with the main window command `link_history(group)` (`check_main`, in
  `build.rs`, `capabilities/default.json` and the main-window-only list of `tests/contract.rs`).
  Shown in the dialog "Group history" from the session menu of a member: newest first, each row
  closed to time, sender, target, outcome and the first line, opened for the whole text with
  "Copy". It reads again whenever the group's messages change.
- **Templates that link.** A workspace template may carry `link` and `askFirst`, each session
  `memberName` and `role` (`WorkspaceTemplate`/`TemplateSession` in `main_store.rs` and
  `src/templates.ts`). All four are optional: an older template loads unchanged and links
  nothing; the store checks member names like the link dialog and at most one lead. "Save
  sessions as template" offers "Link on start" once two chosen sessions can be linked, checked
  when they are linked now; then the template keeps the names and the lead of the group with most
  of the chosen sessions, and that group's "Ask before pasting". On start, `startTemplate` starts
  every session as before, then links the ones whose process got the send client
  (`templateLinkRequest` in `src/links.ts`: shells and failed starts are left out, a name twice or
  a second lead is dropped) with `link_sessions(ids, names, lead, askFirst)`. With fewer than two
  it links nothing and says so. An agent without prompts still turns "Ask before pasting" on;
  the template can only turn it on, never off.

## Adding sessions to a group (2026-11-23)
The owner asked to add more sessions to an existing group instead of unlinking and linking again.

- **Operation.** `Links::add_members(group, chosen, lead)` in `src-tauri/src/links.rs` adds one
  or more sessions to a group under the rules of `link_members`: each a running agent session
  with the send client and in no group yet (`link_already` otherwise, no move between groups),
  the group then at most eight members, a chosen name valid, neither `all` nor `lead` and unique
  among members and newcomers. A derived name steps aside for every name in the group. `lead` is
  the group's lead afterwards, a member or a newcomer. Nothing changes on any refusal; an empty
  list is `link_none_added`. Adding resets the group's budget like an edit.
- **Command.** `add_to_link_group(group, ids, names, lead)` (async, `check_main`, in `build.rs`,
  `capabilities/default.json` and the main-window-only list of `tests/contract.rs`;
  `tests/security_config.rs` checks that the group commands check the window). The window sends
  the names `memberAliases` derives (`src/linkAliases.ts`), now taking the members' folders and
  names into account, and the current lead unless the person picked another.
- **Introductions.** A newcomer gets the full introduction as at linking. Every member gets one
  opened with `Your link group in Hangar grew: "<name>" joined.` that lists all members again,
  plus "Its roles changed as well." when the lead changed in the same step (`Occasion` in
  `links.rs`; the window titles its card "New members in the group", `src/linkIntro.ts`). Like
  every introduction they go into the group's history once pasted or discarded. The step is
  refused while the queue has no room for the newcomers' introductions; a member whose queue is
  full misses its own, as after an edit.
- **Ask before pasting.** The newcomers' introductions follow the group's toggle. A newcomer
  whose agent runs without prompts turns it on, as at linking, and holds what still waits to go
  on its own.
- **Where the person adds.** "Link with …" on a session in no group lists each group with room
  first ("Add to group: shop, cart, docs", one click), then the check boxes for a new group;
  the menu entry now also shows when only a group could take the session. "Edit group" has an
  "Add session …" list of the running agent sessions in no group; a chosen one shows with its
  default name, editable, can be taken out again and can be made the lead; Save renames first
  (so a newcomer may take a name a member gives up), then adds. Ctrl+click now also selects
  members: with the members of exactly one group among the selection, "Link" adds the others to
  that group; with two groups it is not offered.

## Growing and merging groups (2026-11-25)
The owner asked that sessions already linked can be linked further, and did not know that
Ctrl+click selects. A session still belongs to one group only: `hangar-send` names and the lead
assume that.

- **Merge.** Ctrl+click selecting members of two or more groups now offers "Link": the groups
  merge (`selectionVerdict` in `src/links.ts`, plan `merge`). A group always joins as a whole. The
  larger group stays, on a tie the one whose row comes first in the sidebar; its lead stays,
  without one the first absorbed group's lead leads. Absorbed members keep their names; a name the
  staying group has gets the first free number (`web-2`, `uniqueMemberName`, at most 32
  characters). Sessions in no group among the selection join in the same step. "Ask before
  pasting" ends up on when any of the groups had it on. At most eight members in the end.
- **No new backend command.** The window merges with the existing steps: `edit_link_group` turns
  "Ask before pasting" on first where needed, `unlink_group` ends each absorbed group, then one
  `add_to_link_group` adds all its members with their names and the lead, so each member gets one
  introduction naming everybody ("New members in the group" for the staying members, the full one
  for the newcomers). Consequences, accepted: what still waited in an absorbed group and its
  history go, as with "Unlink"; for a moment the absorbed members are in no group. Should a step
  fail, the window links the absorbed groups again with their names, lead and toggle (as new
  groups, so their members get the full introduction again), turns the staying group's toggle
  back off where the merge turned it on, and shows the reason. A backend `merge` would be atomic, but duplicates `add_members` and needs a new
  permission; reconsider when a failure is seen in practice.
- **Menu.** A member whose group has room and something to take (a session in no group, or a
  group to merge with) gets "Link with …" besides "Edit group" (`linkOffer` answers `grow`). The
  dialog then lists the groups to merge with, one click each, and the sessions in no group to add;
  the lead choice is left out, "Edit group" changes it.
- **Discoverable.** "Link with …" in the session menu (Collaboration) shows "Ctrl+click" (Cmd+click on macOS) in
  the shortcut column (`selectClickLabel` in `src/shortcuts.ts`). The selection bar always shows
  "Link", turned off with one short line where it cannot work: one more session needed, or more
  than eight. A Ctrl+click on a session that cannot be linked (a shell, an ended one) selects
  nothing, opens nothing and says so in the bar for five seconds. A plain click still opens a
  session and ends the selection.

## Calmer groups (2026-11-26)
The owner asked for groups that are simpler and calmer: fewer messages from Hangar, a brake the
person can release, larger groups that are not throttled like a pair, and groups that come back
after a restart. Backend part, each rule built with a test in `src-tauri/src/links.rs`,
`link_memory.rs` and `link_service.rs`; the window's wiring follows. Amends point 3, point 5,
the loop brake of point 6, "Introductions" under "Adding sessions to a group" and "No new
backend command" under "Growing and merging groups".

- **Brake and budget scale with the members** (`Limits` in `links.rs`). Rate 3 and budget 10
  per member, the member count taken between 2 and 8: a pair keeps its 6 a minute and 20
  without the person, a group of four gets 12 and 40, a group of eight 24 and 80. Why linear: a
  lead's round in a group of `n` (a task to every member, a result back from each) is
  `2 (n - 1)` deliveries. With fixed bounds a group of eight spent its budget in about one round
  and met the rate within it, a pair after ten; linear keeps one round of every size inside the
  rate and lets each size run a similar number of rounds before the person is asked. The bound
  against an endless loop stays: no group goes past 24 a minute and 80 in all (`Limits::MOST`),
  and the budget still starts again only when the person acts. The bounds follow the group's
  size at each delivery, so a member that leaves lowers them at once.
- **What holds, in the view.** `GroupView` carries `brake` (`none`, `rate`, `budget`;
  `none` while "Ask before pasting" holds everything anyway), `budgetLeft` and `budget`, beside
  the old `braked`. A message the brake held is marked `braked` in the message view.
- **Go on.** `resume_link_group(group)` (`check_main`) is the person stepping in on the brake's
  hint: rate and budget both start again (`Brake::resume`; typing only restores the budget), and
  each message the brake alone held goes on its own again (`LinkQueue::resume_group`). Anything
  that held a message later clears the mark: "Ask before pasting" turned on, a failed paste, a
  claim that ran out, a sender that left. With the toggle on, "Go on" releases the brake but
  sends nothing; the person pastes each card. A message with a secret is never marked.
- **One introduction per member.** A new introduction replaces the one that still waits for
  that member (`LinkQueue::take_introduction`), unless a paste of it runs. A replaced one leaves
  no history entry: it never reached anyone.
- **Settle window.** After a join, a merge or a change of the lead, the introductions wait
  3 seconds (`INTRO_SETTLE_MS`, `LinkMessage::ready_at`) before the window sees them
  (`link_state` leaves them out, `link_message_text` refuses them with `link_held`); the backend
  signals again when they become visible. A further step in that time renews the introduction of
  every member whose one still settles, so several joins in a row reach each newcomer as one
  introduction naming everybody. A plain "Link" is not delayed: nothing can merge with it.
- **No "group grew" message.** Members already in a group hear nothing when others join; they
  ask with `hangar-send --members` when they need to. Only a change of the lead reaches them
  ("The roles in your link group in Hangar changed."), since it changes whom they report to.
  The newcomers get the full introduction. `Occasion::Joined` and its opening are gone, and so
  is the window's "New members in the group" title (`src/linkIntro.ts`).
- **Merging in the backend.** `merge_link_groups(into, groups, ids, names)` (`check_main`)
  merges in one step what the window did with three (`Links::merge`, `LinkService::merge`). The
  rules stay those of 2026-11-25: the staying group keeps id, color, brake and lead, without a
  lead the first absorbed group's lead leads, absorbed members keep their names and step aside
  with the first free number, "Ask before pasting" ends up on when any group had it on or a
  newcomer runs without prompts, at most eight. Nothing that waits is dropped: the absorbed
  groups' messages move into the staying group (`LinkQueue::regroup`), their histories join its
  history in the order they happened (`History::merge`). Only the members new to the staying
  group get an introduction, the staying members one only when the lead changed. Any refusal
  changes nothing. This replaces the window's unlink and add, and with it the moment in which
  the absorbed members were in no group.
- **An introduction without room** no longer goes to the log only. It is owed: the group view
  lists the member in `pendingIntroductions`, and the introduction goes into the queue on its own
  once a message for that member is pasted or discarded (`fill_owed`). A newer one replaces it;
  it goes when the member leaves or the group ends. Adding no longer refuses a step whose
  introductions find no room; "Link" no longer fails on that either.
- **`hangar-send --members`.** Posts to `/v1/members` on the same endpoint with the same send
  token (`TokenScope::Send`; a hook token gets 403, a body over 64 bytes 413). The answer names
  the member's own name and role, every member with `(you)` and `(lead)`, and who leads
  (`LinkGroup::roster`); exit code 0. A session in no group gets `not_linked` (exit code 4) and
  nothing about any group. The introduction mentions the option.
- **Remembered groups.** What is kept: per group the members by workspace key (the UUID a
  session keeps across restarts in `workspace.json`, bound with `snapshot_bind`), their member
  names, the lead and "Ask before pasting", in `link-groups.json` in the local app data folder
  (`link_memory.rs`, `MainStore::load_link_groups`). Not kept: messages, introductions, history,
  session ids, colors, the brake. The file is written after every step of the person that
  changes a group (link, add, merge, edit, unlink, applying or declining an offer), on a blocking
  thread, never when a session ends: when Hangar quits every session ends, and the groups must
  survive exactly that. Reading checks every rule of a live group (2 to 8 members, keys as UUIDs
  once in the whole file, valid unique names, at most one lead, at most 32 groups); a damaged,
  oversized or invalid file gives nothing. At start the members whose key is not in the saved
  workspace are dropped, and a group with fewer than two goes.
- **Offer, then confirm.** After the restore, `link_offers()` answers each remembered group
  whose members' restored sessions run with the send client and are in no group, at least two:
  `{ id, members: { session, name, role }[], missing: <member names>, askFirst }`. Nothing is
  linked before the person confirms: `apply_link_offer(id)` links the running members with their names, lead and
  toggle (an agent without prompts still turns the toggle on), each gets the full introduction;
  `discard_link_offer(id)` forgets it. An offer that is neither waits for the next restart; one
  whose members the person links otherwise loses them and goes once fewer than two remain. Why
  the core of point 3 holds: after a restart no group exists and no agent can reach another
  until the person confirms, and nothing a group carried (messages, history) is stored. All five
  new commands are in `build.rs`, `capabilities/default.json`, the main-window-only list of
  `tests/contract.rs` and the window check of `tests/security_config.rs`.
- **The budget's own answer.** A message the spent budget holds answers the agent that the group
  sent many messages since the person last stepped in (`HeldBy::Budget`), not that many went in
  the last minute, which stays the rate's answer.

### In the window (2026-11-26)
- **Parsed, not passed on.** `parseLinkState` reads `brake`, `budgetLeft`, `budget` and
  `pendingIntroductions` (only members' sessions) of a group and `braked` of a message (only
  for one that waits); an unknown brake kind reads as the rate while the group is braked.
  `parseLinkOffers` (`src/linkOffers.ts`) reads the offers and drops malformed ones.
- **Group menu.** "Allow to go on" calls `resume_link_group` instead of an empty edit; since it
  releases rate and budget at once, the hint after it is one sentence ("New messages go on their
  own again.") and the old "wait for a quiet minute" hint is gone. The menu's note names the kind
  ("Too many messages within a minute" or "The group used up its deliveries"); without a brake,
  once part of the budget is used, a quiet note says how many of the budget still go on their
  own; owed introductions show as "Introduction for <session> follows" (`groupMenuEntries` in
  `src/linkCards.ts`).
- **Merge.** The selection's merge calls `merge_link_groups` once; the window's unlink, add and
  roll back are gone. The single sessions among the selection join with the names
  `memberAliases` derives; the backend steps absorbed names aside itself.
- **Offer after a restart.** The window asks `link_offers` whenever a session gets its workspace
  key (`snapshot_bind`) and whenever the link state changes, so an offer appears as soon as two of
  its sessions run. One offer at a time shows as a bar below the session list
  (`RelinkOfferBar.tsx`): "Link the group from before the restart again?", the members by
  session title, "Not here: …" for the missing ones, "Link" and "Discard". Why there and not a
  toast: it is the place and shape of the selection bar, so nothing new to learn; it concerns
  the rows right above it; it stays until the person decides instead of timing out, and it
  never covers the terminal. A decided offer hides at once and shows again only if the backend
  refused the step.

## Simpler cards (2026-11-20)
The owner reported that the card below a member row ("Paste", "Paste and send", "Discard")
sometimes did not go away, and asked for it to be simpler. Causes found in the code, each built
with a test (`src/partnerMessage.test.ts`, `src/messageCard.test.ts`, `link_service.rs`):

- **A send to a working target waited without end and without a word.** `deliverMessage` holds
  while the target works (`holdUntilPaused`, no time limit, as decided). For link cards `onHeld`
  did nothing, so the card stood with greyed-out buttons; a session whose attention wrongly
  stayed "working" kept it forever. Now the card shows "Sends once {session} waits" with
  "Cancel" (`HoldProbe.cancelled`, result `cancelled`); the cancel counts until the paste begins
  (`onSending`), and the card goes by itself once the message is in.
- **No reload after an action.** Pasting and discarding relied on the backend's event alone; a
  removal that failed (`link_message_gone`, the message went meanwhile) left a stale card and an
  error for a message that had arrived. Now every card action reads the list again afterwards
  (`sendFromCard`), a message that is gone already counts as done without an error, and a
  discard hides the card at once (`discardFromCard`) and shows it again only when the backend
  kept the message.
- **A message that left the list during the wait** (group unlinked, target left) kept the wait
  running and later showed `link_message_gone`. The wait now ends when the backend no longer
  lists the message, without a word (`cardNotice`).
- **A claim nobody closes.** A window reloaded mid-paste or a lost answer left a message claimed
  for good: invisible (claimed messages show no card) and taking one of the five places. A claim
  now runs out after `CLAIM_TIMEOUT_MS` (120 s, `LinkQueue::release_stale`, applied on every
  `link_state` and `link_message_text`); the message then waits as a card, never on its own
  again. The window reads again once after that time while any message is claimed. A paste has
  no hard upper bound: the window waits up to 30 s for each stuck piece of input
  (`BUSY_LIMIT_MS` in `src/sessionInput.ts`, restarted after any progress), behind the input
  queued before it. So a slow automatic paste can outlast the claim; the window keeps the ids of
  the automatic deliveries it runs and shows no card for them (`heldBySession(messages,
  delivering)`), and a click on such a message is refused, so it is never pasted twice. A message
  whose paste went in but whose close was lost can still come back as a card, which the person
  sees and can discard.
- **Overlapping reads.** Each event reads the whole list; reads can overlap (`link_state` waits
  for the settings readers first), so an older answer could bring back a card a newer one had
  dropped. Only an answer newer than the last applied one counts now (`latestOnly`). Not seen in
  practice; the guard costs nothing.
- **Arm delay.** Link cards armed with the partner messages' generation only, so a new link card
  did not arm the others. All cards now arm anew whenever any card in the sidebar appears or goes
  (`cardsKey`).
- **Two clicks.** The busy flag lived in React state, read from the render; a send now starts
  through `CardSends`, which refuses a second start for the same message.

The card itself: sender and time in one line with a close mark (discard, tooltip and
`aria-label`), the text cut to 4 lines or 240 characters with "More", one primary "Send"
(paste and Enter) and "Paste only" as a text button. The same card serves partner messages;
their rule (nothing pasted before a click) is unchanged.

Why the window waits and the backend does not deliver on its own after the click: the wait
claims nothing (the claim comes only with the paste), so a reloaded window or a cancel leaves
the message as it was; the same path serves partner messages, which have no automatic delivery;
and no new state or command is needed in the backend. A window reload ends the wait, and the card
simply offers "Send" again.

## Calmer groups, package 1 (2026-11-26)
The owner asked for groups to be simpler and calmer: fewer cards, a place that says what goes on
in a group, and introductions that do not end as cards while an agent works. Window only; the
backend is unchanged. Each rule is built with a test.

- **Patience of introductions** (`deliveryPatience` in `src/links.ts`). The few seconds of
  patience exist for the trust dialog a session may show before its first task. They now apply
  only while the target never finished a task: `AttentionTracker.finishedTask` (`src/attention.ts`)
  turns true when a working phase ends quiet and false on a restart. An introduction to a session
  that finished a task (after sessions joined, the roles changed or a merge) waits for a working
  target without a limit and then has the 30 seconds of a member's message, like any message.
- **Introductions to resumed sessions (2026-12-23).** After a restart of Hangar every member rests
  with its resumed conversation and has neither finished a task nor sent a `Stop`, so linking the
  group again used to leave one card per member. For an introduction, a resumed target at rest
  whose screen ends in Claude Code's empty input line now counts as ready (`emptyInput` in
  `autoReadiness`, [[agent-prompt-shapes]]), and it has 30 seconds instead of 5, because it may
  still load. This ends once the person interrupted the session, it rang the bell or it finished
  a task (`emptyInputCounts`), and it never applies to a member's message: that must not set an
  interrupted agent to work again. A question, a dialog, a draft, typing and "ask before pasting" hold the introduction as
  before. Members of other programs still get a card.
- **On the way.** The group's label shows "2 on the way" in quiet text while messages go on their
  own: every message marked to go on its own, whether its paste has claimed it yet or not, and
  one this window still pastes after its claim ran out (`pendingByGroup` in `src/linkCards.ts`).
  A message that waits for a click is a card and not counted, also while a click's paste claims
  it. Its tooltip and, for screen readers, its description list each one as
  "app to web: first line". It sits in the label's own row, not on a session row, so it takes no
  width from a row and cannot be mistaken for the red sub-agent count beside a row's title.
- **Message stack.** From two cards below one row on, the cards sum up in one line: "3 messages
  from the group", the senders, a secret hint when any of them seems to hold a key
  ([[0015-secret-guard]]), "Send all", "Discard all" and "Show each" for the single cards. Its
  buttons arm like a card's (`useArmDelay`). "Send all" sends one message after another, oldest
  first, each once the one before went in (`sendInTurn`): every message stays a prompt of its own,
  so the next waits until the target paused again; the first that does not go in (cancelled, not
  ready, refused) stops the rest, which stay as cards. While one is sent, the line says so with
  "Cancel".
- **One introduction per group.** Every introduction lists the whole group, the roles and how to
  write (links.rs `introduction`), so only the newest of a group shows as a card below a row
  (`stackCards`); the older ones are discarded along with it when it is sent or discarded, and
  appear in the history as discarded. When a newer introduction goes in on its own, the older
  ones still waiting as cards for that session in that group go too (`olderIntroductions`); a
  member's message is never taken along.
- **The label's menu.** A click on the group's label opens a menu instead of Edit group: while the
  brake holds, "Automatic delivery paused" with "Allow to go on"; the lead as a choice among the
  members ("No lead" first); then "Edit group …", "Group history …" and "Unlink", the same
  entries and handlers as the session menu of a member. "Allow to go on" is an `edit_link_group`
  that changes nothing, which the backend counts as the person stepping in (`Brake::person_acted`):
  the budget starts again. The rate's brake is not released by it and still needs its quiet
  minute; the group reports only `braked`, so the window reads the state again after the edit:
  no brake any more says "New messages go on their own again", a brake that still holds says
  the group sends too fast and goes on after a quiet minute (`resumeNotice`; replaced by
  `resume_link_group` the same day, see "In the window" under "Calmer groups"). Choosing a
  lead is an `edit_link_group` with the new lead, so the members get the introduction of changed
  roles as before.
- **No "Paste only" on link cards.** A member's message is a prompt for the agent, not a draft for
  the person; "Send" alone stays. Partner message cards keep "Paste only".

Left for a later package, since they need the backend: the kind of brake in `GroupView` (rate or
budget) and a command that releases both and lets the held messages go on their own again; one
introduction per member in the queue (a newer one replacing the queued one) instead of discarding
older ones in the window.

### Never into the person's draft (2026-11-26)
An automatic delivery pasted into a member while the person had a half-typed prompt in its input
line; its Enter sent the prompt along. The draft was only known from xterm's `onKey`, so text that
reaches the program without a key press (a paste with Ctrl+V or the menu, a dropped path, dictation,
a note or snippet pasted from the app, dead keys and IME input) never counted, and after 4 seconds
without a key the message went in. Prepending the message instead was rejected: its Enter would
still send the draft.

- `src/inputDraft.ts` follows the input line from every key and paste that reaches the program,
  keeping only a count, never the text. Enter (not after a backslash) and Ctrl+C clear it;
  Backspace to empty and Ctrl+U clear it only while the cursor stayed at the end of one line.
  Cursor moves, word deletes and Up or Down (a history line) leave the content unknown, which
  counts as a draft until Enter or Ctrl+C. Escape sequences that are no key press (replies, focus,
  mouse, the wheel in a full-screen program) change nothing; a lone Escape never clears, since
  agents differ there.
- `autoReadiness` answers `draft` first. A draft is waited for without a limit and its time counts
  against no other patience; the message shows as a card that says it waits for the person's input,
  and goes on its own once the draft is gone and the target is ready by the rules above. The
  card's "Send" stops the automatic delivery and sends it by hand, as the person's own choice.
- The delivery's own paste does not count (`pasteToSubmit`); a draft seen between that paste and
  its Enter is the person's keys, so the Enter stays back and the message stays in the input line.
- Partner messages and every other send (cards, "Send to several", agent commands) go only on the
  person's click, so the guard applies to link messages, the only automatic delivery.

### At the prompt by the agent's hooks (2026-11-29)
Messages to a Claude Code member never went in while it ran a background sub-agent or background
task, although its prompt waited for input: three messages stayed "on their way" without a limit.
Measured cause: the member's transcript shows its turn ending (`stop_hook_summary`) at 10:02,
10:05, 10:08 and 10:14, and the person even typed prompts there, but the background agent's
progress line kept redrawing, so the attention tracker (`src/attention.ts`) saw continuous output
and kept the state "working" from 10:04 on. A member's message waits for a working target without
a limit, and the delivery also needed the output quiet for `READY_QUIET_MS`, which never came.

- The notice hooks of [[0016-permission-notices]] already reach Hangar for every Claude Code
  session from 2.1.268. `src-tauri/src/agent_turns.rs` reads them as a second signal: `Stop` puts
  the session "at prompt"; `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`,
  `SessionEnd` and any dialog on the asks route take it out; an answered MCP question or an
  unknown event change nothing. The process end clears it, and a notice that arrives after the
  end sets nothing (the same token check under the gate's lock as the dialog signal). It has no
  time limit: a prompt may wait for hours.
- **Sub-agents.** A background sub-agent's tool hooks run in the main agent's session and carry
  `agent_id` (measured for `PreToolUse`, `raw/2026-11-22-claude-hook-agent-id-measurement.md`).
  Without a look at it, the sub-agent's next `PostToolUse` would take the prompt away again
  seconds after the `Stop`, and the fault would stay. `gate::parse_notice` keeps only whether
  `agent_id` is there, never the id; such an event changes neither the prompt nor, on the clear
  route, the dialog signal. A dialog on the asks route counts whoever shows it. The fields are
  taken in their order, so a body cut off at 64 KiB by a large `tool_input` or `tool_response`
  still gives the event's name and `agent_id`, which Claude Code writes first. A `Notification`
  cut off or broken before its type counts as unreadable, so the route decides as before and a
  dialog on the asks route is never missed.
- **`PreToolUse`.** A turn may start without `UserPromptSubmit`, and its first tool may ask in a
  dialog that an Enter would answer with "Yes". So the notice hooks now also report `PreToolUse`
  (matcher `*`) to the clear route, which never decides: the main agent's tool call takes the
  prompt away before its dialog can appear. In a gate session this group joins the gate's own
  `PreToolUse` group; the gate's hook keeps its matcher, its `onFailure` and its decision.
- **Taken at the claim.** When the backend claims a message for an automatic paste
  (`link_message_text` with `automatic`), `LinkService` tells the gate service through a callback
  set in `lib.rs` (`set_auto_claimed`, looked up through the app so the two services do not keep
  each other alive), and the target leaves the set until the agent's next `Stop`. The window keeps
  the same rule (`takePrompt`, `followPrompts`, `promptWaits` in `src/links.ts`): the next message
  to that target counts the prompt as waiting only after the set dropped it and held it again, so
  a stale read cannot send a second message into the turn the first one started.
- **Given back without an Enter.** A claim that ends `failed` or `held` sent no Enter, so no turn
  starts and no `Stop` comes. The window releases its mark (`afterDelivery`), and holding the
  message (`hold_link_message`) gives the backend's prompt back (`AgentTurns::give_back`) if the
  message was still claimed automatically and no notice of that session (a sub-agent's aside)
  arrived since the claim; a notice since then says where the agent stands instead. After `held`
  a question or dialog is open, but the prompt coming back is safe: `autoReadiness` checks the
  dialog signal and the screen's question before `atPrompt`, and the kept draft holds the next
  message as well.
- The window reads the set with `agents_at_prompt` (main window only) on the same payload-free
  `permission-waits-changed` signal and passes it as `TargetFacts.atPrompt`. `autoReadiness` lets
  a draft, typing, a question, a gate decision and a reported dialog win as before; then
  `atPrompt` means "ready" whatever the attention state says, and `deliverAutomatically` no longer
  waits for quiet output for such a target. Bracketed paste is still required, and the check after
  the backend's claim stays.
- **Before the Enter** `deliverAutomatically` looks once more: a question, a gate decision or a
  reported dialog that came up after the paste keeps the Enter back (result `held`); the message
  is not closed and becomes a card, while its pasted text stays where it went. The delivery's
  paste is no draft by itself (`pasteToSubmit`), so a `held` text would otherwise go out with the
  next delivery's Enter: `keepPasteAsDraft` (`InputDraft.contentUnknown`) counts it as a draft
  until Enter or Ctrl+C, and the next messages wait as cards that say so.
  Accepted for this rare case (a dialog within the Enter's 80 ms): the card's "Send" pastes the
  text once more behind the copy in the input line, so the agent gets it twice. The person who
  sees the text standing there sends it with Enter or clears it with Ctrl+C and then uses the
  card; no message is lost.
- Without the signal (other programs, Claude Code before 2.1.268, a session whose working folder
  switched the hooks off) nothing changes: the attention state and the quiet output decide.

> [!question] Unverified
> Whether Claude Code sends `UserPromptSubmit` when it starts a turn on its own is not measured:
> a background task handing its result back, or a `Stop` hook that answers with
> `"decision": "block"` and so keeps the turn going after its `Stop` was reported. Until that
> turn's first `PreToolUse` it may still look "at prompt"; a message pasted then lands in Claude
> Code's own input queue and is taken as the next prompt after the running turn, not lost. A
> dialog of that turn's first tool comes after its `PreToolUse` and is therefore never answered.
> That a sub-agent's `PostToolUse` carries `agent_id` like its `PreToolUse`, and that the main
> agent's hooks never do, follows from the hooks reference and the `PreToolUse` measurement and
> is not measured for `PostToolUse` itself.

## A box instead of the bracket (2026-12-05)
Amends point 1 and the group's label ("On the way" and "The label's menu" under "Calmer
groups, package 1") for the expanded sidebar: the box's head is that label now. The owner chose
this form on 2026-12-05: the thin bracket in the group's color ran right beside the program
group's gray tree guide and got lost there. Window only; `src/linkBoxes.ts` (pure, tested) and
`LinkBox` in `src/LinkMark.tsx`; its texts are `links.box*` in `src/i18n/`.

- **Box.** The members of a link group that follow each other in a sidebar group sit in a box
  with a rounded frame in the group's color and a light tint of it. The box starts left of the
  group's tree guide, which runs on through it, so the rows keep their place, width, elbows, the
  accent way to the row on screen, the tree flow, the sub-agent tree and the waiting cards.
- **Head.** Chain icon, "Link group · N", "2 on the way" as before; a click on the name opens the
  group's menu, the chevron at its right folds the box. The lead's crown stays on its row.
- **Folded.** Only the head stays and hangs off the tree guide like a row. It shows a ring with the
  number of waiting sessions, a dot with the working ones (state colors) and the messages that
  wait for a click, so nothing waiting folds away unseen. All boxes of a group fold together; the
  fold is kept with the folded sidebar groups (`closedAgentGroups`) under a key hashed from the
  sorted member names (`linkBoxKey`), because group ids start anew with every run and a
  remembered group comes back with its names.
- **Brake.** The frame is dashed while the loop brake holds: shape, not color alone.
- **Order.** When a group forms or grows (linked, joined, merged into), its members are pulled
  together once in the session list itself, per sidebar group, at the place of the topmost
  member, so the list jumps least (`gatherMembers` in `src/sessionGroups.ts`, reducer action
  `gathered`, `membersToGather` in `src/linkBoxes.ts`). A group that shrinks keeps its order, and
  the first link state the window reads is only remembered, so a reload does not reorder. Pulling
  them together only on screen was rejected: a drop below a member would then do nothing visible.
  After that the person's order stands (drag, Alt+arrows); members moved apart again get one box
  per run, each with its own head, as do members in another sidebar group. Alt+arrows pass a
  folded box in one step (`groupStepIndex` with the hidden rows). The collapsed sidebar keeps its
  colored edge per run (`linkRailEdges`).
- **Sub-agents.** The sub-agent tree and its watch rest while the active session's box is folded,
  as they do in a folded sidebar group.

## Amendment 2026-12-09: programs whose prompts are not known
`runs_unattended` knew Claude Code, Codex CLI and Aider (settings files) and the start arguments of
Gemini CLI and GitHub Copilot CLI. Any other agent CLI counted as "asks", the wrong "no" the module
comment warns about. Now `unattended::prompts_unknown` is true for every program that is none of
those five and no shell (`pwsh`, `powershell`, `cmd`, `bash`, `sh`, `zsh`, `fish`, `dash`, `ksh`, `nu`,
`wsl`): a new group with such a member starts with "Ask before pasting" on (`MemberFacts::prompts_unknown`,
`starts_asking`). The link dialog does not call it "without prompts" (nothing shows that it is). It is
decided at the creation of a group, and when a program of unknown prompts joins or is merged into a
group that had none before; a group that had one already keeps the person's choice. A group that is
restored (an offer) or set up from a template carries its stored choice and is not turned on by
unknown prompts (`LinkRequest::choice_made`); an agent known to run without prompts still is. No catalog field: the command's file name decides, so a custom profile of an
unlisted agent is covered too, and so is a wrapper such as `node` (the person can switch it off).
> [!question] Unverified
> Whether the agent CLIs of the catalog other than the five (OpenCode, Cursor CLI, Goose and others)
> can skip prompts by a file or an argument was not researched; the rule does not depend on it.

## Evidence
- [[cross-project-paste-measurement]]: a bracketed paste with a header line arrives as one prompt,
  Enter as a separate write submits it (Claude Code, Codex CLI, Pi, Aider on Windows).
- [[paste-opencode-gemini-measurement]]: the same for OpenCode 2.3.2 and Gemini CLI 0.70.0 on
  Windows; Gemini CLI's trust dialog also takes the paste.
- The send route, token scopes and queue limits as built in [[0012-cross-project-messages]].

> [!question] Unverified
> Automatic Enter while an agent shows a permission or trust prompt: the target state must be
> "waiting for you" at the prompt, not at a dialog. The readiness signals of 0012 cannot always tell
> these apart; the loop brake and the per-group toggle are the fallback. For Claude Code from
> 2.1.268 the notice hooks of [[0016-permission-notices]] narrow this gap for permission and MCP
> input dialogs, without closing it: any process of the agent holds the notice token and can clear
> the signal, and a working folder's settings can switch the hooks off (such a member makes its
> group ask before pasting). A trust dialog at the first start has no hook and keeps the fallback.

> [!note] Secret guard
> A member's message whose text seems to hold a key or token waits as a card with a hint and never
> goes in on its own ([[0015-secret-guard]]).
