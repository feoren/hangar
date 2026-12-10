---
title: "ADR 0040: The second brain"
type: decision
status: accepted
superseded_by:
tags: [second-brain, webgl, notes, git, claims, sidebar, minimap, performance, power-saving, search, context, shapes, designs]
sources: []
created: 2026-12-05
updated: 2026-12-10
---

# ADR 0040: The second brain

## Context
The owner asked for a 3D view "like a brain with synapses and moving neurons, a second brain" of
the project, unique and beautiful. A first version sat at the top of the home view; the owner
then asked to keep the home view as it was and give the brain a place of its own: a brain button
beside the home button and above the session, its own view in the body with a choice of project,
and a button to dock it as a minimap in the left sidebar above "Recently opened". Hangar runs all
day next to agents, so the brain has to stay calm and cost nothing while it is not shown, in the
dark and the light theme.

## Options
| Option | For | Against |
| --- | --- | --- |
| `three` (MIT) | scene graph, cameras, materials, picking helpers | a large module of which Hangar would use points, lines and one camera (size see below) |
| Own WebGL2, no dependency | exactly the two programs needed (soft points, lines), a 41 kB lazy chunk (15 kB gzip) measured, full control over blending per theme and over when frames are drawn | the camera matrix, picking and context loss are our own code |
| 2D canvas with a projected 3D layout | no GPU code | additive glow, depth fade and 2000 soft points per frame cost far more CPU than a GPU draw |

> [!question] Unverified
> The size of `three` (several hundred kB minified, little of it tree-shakable) is an estimate
> from memory; it was not installed and measured here. The decision does not rest on the exact
> number: the own renderer needs no dependency at all.

| Place | For | Against |
| --- | --- | --- |
| Top of the home view (first version) | seen without a click | pushes the calendar and the cards down, and the owner wants the home view unchanged |
| Own view in the body (chosen) | the whole work area for the brain, reached from the sidebar and from above the session, like the home view | one more view to leave again |
| Minimap docked in the sidebar (chosen, optional) | the brain stays in sight beside the work | a second WebGL context and a little sidebar height |

## Decision
Own WebGL2 renderer, no new dependency, loaded with `React.lazy` only when a brain shows.

**Where it shows.**
- A brain button beside the home button in the sidebar (also in the folded rail) opens the last
  chosen project, else the active session's; a brain button in the bar above the session (left of
  the panel switch) opens the active session's project. Both are pressed while the view shows and
  close it again.
- Each session row's hover actions hold a brain button as well (`RowBrainButton` in
  `src/Sidebar.tsx`; not while the row is renamed, not for update sessions): it opens the big view
  on that session's folder without activating the row, so any project in the list is one click
  away.
- The view takes the body like the home view (the sessions step aside and keep running): a head
  with the title, the project chooser, the search, "Dock in the sidebar" and the way back, the
  brain, a caption. The home button leads from the brain to the home view; choosing a session
  leads back to the sessions.
- The chooser lists the open sessions' folders (the active one first), then the recently used and
  the favorite folders, each once, at most 16 (`src/brainDock.ts`). Files of a folder without a
  running session show but do not open (the read-only viewer belongs to a session).
- Docked, a section "Second Brain" with the project's name sits in the sidebar above "Recently
  opened", with a fold like the other groups and a button to take it out. Its minimap is one
  button that opens the big view; no cards, no dragging. While the big view is open, the minimap
  rests and the section says so, so **only one WebGL context** runs at any time. With the sidebar
  folded there is no minimap.
- Open, the section is as tall as the splitter on its top edge sets it, like Recently opened and
  New session; each group's height is kept in the layout and fitted to the sidebar so the session
  list keeps its minimum (`src/layout.ts` `fitGroupHeights`). A drag keeps the line under the
  pointer: the group grows from the list's free room, then from the open group right above, and
  no group below the line changes (`dragGroupHeights`). Recently opened is never taller than its
  rows. While its group is dragged, the minimap resizes at its own 10 frames per second
  (`src/pacer.ts`), since each resize draws anew.
- The chosen project and the dock live in the layout (`layout.brain`) and survive a restart.
- The setting is now "Offer the Second Brain" (Settings > Appearance, on by default). It stays
  because the buttons take room in the sidebar header, above every session and in each row's
  hover actions; turned off, neither the buttons nor the minimap show and the code is never
  loaded. Without WebGL2 (`src/brainSupport.ts` asks once with a throwaway context) nothing is
  offered either.

**Data (backend).** The command `project_brain(folder)` (`src-tauri/src/brain.rs`, main window
only) takes a folder, since the chooser offers recent places without a session, but reads it only
when the backend knows it itself: a session's folder (and a worktree session's repository), a
favorite or a recent folder from the stored preferences, the same rule as the activity calendar
(`brain_folder` in `commands.rs`). A stored choice that left those places falls back to the first
place. `check_folder` then refuses relative paths, shares, devices and links off the local drives
(`no_links::folder_place`), a drive's root and the home folder; one read per folder at a time.
It reuses the file tree's index (`git ls-files` in a repository, ignored files left out; otherwise
a bounded walk that never enters a link) and adds fixed limits:
- at most 1500 neurons (folders included), 12 folder levels, build and dependency folders left
  out (`node_modules`, `target`, `.venv`, ...); notes first, then files by depth;
- notes (`.md`, `.markdown`) read for links: at most 600 notes, 256 KiB each, 24 MiB in all,
  4 s; never through a link or a reparse point (a cloud placeholder would be downloaded), opened
  with `open_regular`;
- links: wiki links (by name, the note in the same folder first, else the shortest path; or by
  path), Markdown and reference links (relative to the note, never above the root, web and mail
  addresses left out), code blocks and inline code skipped; at most 64 per note and 3000 in all;
  only links that name a neuron become synapses;
- files changed together: `git log --no-merges --relative --name-only -z -n 400`, commits with
  more than 24 files left out, pairs from 2 shared commits on, the strongest 400;
- nothing of a file's content reaches the window, only paths and the synapses between them.

The big view and the minimap share one read per folder (cached until a session of that folder
finished its work). While a folder is read again, the last graph stays on screen; the backend's
"still being read" (a second session of the folder finished during a read) is asked again once
after 800 ms, and a failure shows only while there is no graph yet (`src/brainLoad.ts`). Folder
to file synapses follow from the paths in the window (`src/brain.ts`).

**Live activity (frontend).** From what the window already has: the sessions in the brain's
folder become glowing cores in the middle (state color from the state looks, their running
sub-agents as small satellites), the files their agents changed (local claims) the neurons they
think toward. A claim that is new or names new lines fires its neuron; a working agent sends a
thought impulse to one of its files about once a second. Impulses pass on to up to two neighbors,
weaker each time, at most 160 at once (`src/brainPulse.ts`).

**Shape.** Two hemispheres with a flat inner wall, a temporal lobe, a lateral fissure and gyri,
a cerebellum, the root as a thalamus (`src/brainLayout.ts`). Each top level folder takes a lobe,
the hemispheres balanced by file count; subfolders take parts of the lobe further in, files lie on
the cortex, root files in the cerebellum. A short grid-based relaxation keeps neighbors apart and
pulls linked files together. The layout is seeded by the folder, so a project always looks the
same. A fixed dust of 2200 points on the ridges of the gyri gives even a small project the form of
a brain.

**Look.** Dark: additive blending, the brain glows. Light: premultiplied alpha, the brain is drawn
like ink, a glow deepens a color. Colors only from the theme's tokens (accent for files, `--link-0`
for notes and their links, `--link-1` for files changed together, the state looks for agents).
Depth fades and blurs a little away from the brain's middle; in ink far less (a third of the
blur, a quarter of the growth, a fainter halo) and the dust lighter and smaller, so the light
theme reads as a clear drawing instead of grey blots. Until the person zooms, a narrow view steps
back so the whole brain fits (`fitDistance`). Synapses are quiet threads (dark: folder lines at
0.09 alpha, note links at most 0.4, files changed together at most 0.32; ink a little stronger), so
the glow belongs to the neurons and the impulses; an impulse runs 2.4 brain units per second, about
a second across the brain. The owner found the first look (alphas about twice as high, 0.75 units
per second) too bright and too slow (2026-12-05). In the minimap at 10 frames per second an
impulse moves 0.24 units per frame, so a synapse of half a unit is crossed in about two frames:
there its impulses read as short flashes rather than travel.

**Rest.** No frame at all while reduced motion is asked for, while power saving is on, while the
window is hidden or the canvas is out of view; then one still frame, redrawn on input, with the
agents' files as a steady light. Otherwise the big view draws 60 frames per second while an
impulse, a drag or the spin after it moves and 30 while it only breathes, the minimap always 10,
at one device pixel per pixel; its impulses never ask for more frames. Between slow frames the
window sleeps (a timer, not a frame callback per screen refresh). Without WebGL2, or after a lost
context, a quiet line instead; the canvas stays, so both views draw again once the GPU gives the
context back.

**Input (big view).** Drag turns (the spin coasts back to the idle turn), the wheel zooms (at the
limit the page scrolls on), hover shows the name, kind, folder and number of connections and
lights the synapses, a click opens the card at the neuron or core (below), the search dims
everything but the matches and flies to the best one. No new shortcut: the two buttons are
enough, and a shortcut must not be a plain Ctrl+letter. Moving the view came later (below).

## Shapes
The owner asked for more forms than the brain. A shape decides only where the neurons, the cores
and the dust sit and how synapses arc; synapses, impulses, the minimap and the live activity are
the same in every shape. The brain stays the default; the choice is `brainShape` in the settings
(unknown values fall back to the brain), picked in Settings > Second Brain with a still picture
per shape (SVG drawn from the shape's own dust, so no second WebGL context) and switched quickly
in the big view's head beside the project chooser. A change glides: every neuron, the dust, the
cores and the arcs blend over 0.9 s, each neuron on its own slight delay; with reduced motion,
power saving, a hidden window or an off screen canvas it jumps (`setShape` in
`src/brainController.ts`). Layouts are pure and seeded by the folder (`src/brainShapes.ts`,
`src/brainForms.ts`, names in `src/brainShape.ts`) and cached per graph and shape.

| Shape | Neurons | Cores (sessions) | Arcs of links |
| --- | --- | --- | --- |
| Brain | as above | the middle between the hemispheres | toward the middle |
| Galaxy | top level folders are four spiral arms, balanced by file count, a folder's files along its stretch of the arm; the project's own files in the bulge; the disc leans toward the camera | a small ring in the bright core | through the bulge, like lanes |
| Tree | folders are branches that fork from their parent, files a sunflower head at the branch end, the project's own files a dish of roots below the foot | up the trunk | straight along branches, moderate for links |
| Sphere | every file on one shell (a kd-halving of a golden spiral hands compact patches to depth first runs of files), a folder inside, below the mean of its files; a ring of dust | a cluster in the middle | over the surface, computed from the chord length |
| Double helix | time line: files by last change, strands alternate, folders on the axis at the median of their files' times, the root at the bottom | the top of the axis, the present | across the axis, like rungs |
| Nebula | force layout: files changed together pull hardest, links less, the folder tree a little, grid repulsion, then twisted and leaning | a loose ring in the densest part | gentle |
| City | folders are quarters: a weight-split treemap of the ground (`cutLots`), files buildings on a grid in their lot, the height from activity (recency rank and link count, the data has no file size); the dust draws streets and building edges | above the skyline | low, like cables |
| Solar system | top folders are planets on orbits, the one with the newest file innermost, files moons in a disc round their planet; the project's own files the sun | round the sun | across the orbits |
| Coral reef | folders branch up from a sea floor as colonies in a sunflower, files polyps along the branches, relaxed apart | above the reef | moderate |
| Mycelium | a flat, slightly bowled network: folders on radial sectors, files at the tips of the hyphae; the disc leans | a ring round the middle | flat |
| Crystal | a column per folder with files, out of one core in an upward biased golden spiral, files a hexagonal tip | in the core | short |
| Constellations | a flat, tilted sky; each folder with files one figure of random-walk stars joined by its folder synapses, faint background stars as dust | between the figures | flat |
| Atom | the project's own files a packed nucleus, every top folder an orbit, deeper folders on outer shells (up to five) | in the nucleus | across the shells |
| Swarm | files a flock along a figure-eight path; neurons near a working core glide out of a clearing (`dodgeSwarm`), the dust drifts and parts in the vertex shader | on the path, inside the flock | gentle |

Every shape stays in one frame (radius 0.95 around the vertical axis, height 0.75), so the camera
distance (`fitDistance`) and the picking need no shape knowledge; a test projects neurons, cores
and dust from 24 sides at several aspect ratios and holds them in the view. The minimap looks a
little closer than the big view on purpose; wide shapes stand back by `MINI_SCALE`.

The eight shapes from the city on (2026-12-08) bring their own dust from the project
(`BrainLayout.dust`: streets, orbits, columns, figure lines), so the haze shows the structure;
the older shapes keep their generic dust. Their layouts are linear or near linear in the number
of neurons (see Evidence) and live in `src/brainFormsBuilt.ts` (city, crystal, atom),
`src/brainFormsLiving.ts` (coral, mycelium, swarm) and `src/brainFormsSky.ts` (solar system,
constellations), with shared parts in `src/brainFormParts.ts`. The swarm moves only while the
brain moves: its drift is scaled by the breath, which is zero in calm mode, with reduced motion,
power saving or a hidden window, and its clearing changes by a glide when the set of working
sessions changes, not per frame. Calm mode is now a still reason of its own (`calm` in
`src/brainPulse.ts`), named in the caption.

**Motion inside a shape (2026-12-10).** Three shapes move where physics says they should, beyond
the camera's idle turn. A layout may carry `motion` (`src/brainOrbits.ts`): per neuron an axis
through the middle, a rate, a sway and, for a moon, the neuron it also circles; `moveInto` turns
the laid out positions to a time without allocating, and time 0 is the layout bit for bit. The
solar system's planets circle the sun by Kepler's third law (rate by radius to the power -1.5, the
innermost about 75 s per orbit, the outermost about 7 min), their moons travel along and circle
them as one slow disc (about 50 s), the sun turns about itself (about 2 min, its files and glow
alike), the dotted orbits stay. The atom's electrons circle on their orbits, each plane at its own
pace and every second one the other way, the outer shells slower; the nucleus and the orbits'
dust hold still (a tremble would read as noise, and a dotted ring turning along itself shows
nothing). The galaxy turns with a faster bulge (about 70 s against about 3 min for the arms); the
arms turn as one pattern and only sway a little tighter and looser, because truly faster inner
arms would wind up into rings within minutes (the winding problem; density waves are the physical
answer). The dust turns with a disc in the vertex shader by the same formula (`discAngle`), so
the neurons stay on their arms. The other shapes stay as they are: a turning sphere, helix or sky
of constellations is only the camera's turn again, and a brain, a tree, a city, coral, mycelium,
a crystal or a nebula has no motion of its own that would help reading it; the swarm keeps its
drift. The motion's time runs only while the brain moves (so it stands still with the breath)
and eases to rest while a card is open, the search shows a match or the pointer rests on a
neuron or core, then eases on from where it stopped. Picking, hover, the arcs, impulses, thoughts,
the card's anchor and a glide's goal all use the moved positions; a glide blends the dust already
turned and hands the turn back to the shader at its end. Each frame of motion rewrites the
neurons' and arcs' buffers in place and stays at the breath's 30 frames (10 in the minimap, which
runs its own time). Tests: `src/brainOrbits.test.ts`.

## Designs
A design is the look, free to combine with any shape: background, the colors of files, notes,
folders, the root, dust, tree synapses, links, shared commits and impulses, and the glow. The
choice is `brainDesign` in the settings (unknown values fall back to `standard`, so older settings
read as before), picked in Settings beside the shape with a small swatch per design and switched in
the big view's head beside the shape. The table is data (`DESIGN_LOOKS` in
`src/brainDesigns.ts`, names in `src/brainDesign.ts`), one look per theme:

| Design | Dark theme | Light theme |
| --- | --- | --- |
| Standard | the theme's tokens, as before | the theme's tokens, as before |
| Blueprint | light lines on deep blue drafting paper | dark blue ink on pale gridded paper |
| Neon | pink and cyan on a synthwave sky | the same dark stage |
| Ink and paper | warm ink on dark paper | black and red ink on warm paper, drawn without additive glow |
| Bioluminescence | soft cyan glow in the deep sea | the same dark stage |
| Terminal | green phosphor on black with scan lines | the same dark stage |
| Thermal | colors by age: a ramp from cold blue (a year or older, or no time) to white hot (today), on a log scale of days; a folder takes its warmest file | the same dark stage |
| Aurora | green and violet northern lights on a night sky | the same dark stage |
| Kintsugi | gold seams on black lacquer | gold and slate ink on white porcelain, drawn without additive glow |

Dark designs keep their dark stage in the light theme on purpose: their colors only work as light
on dark, and the stage is a framed picture inside the light page. The agents' state colors
(working, waiting, failed) stay the theme's in every design, so a state reads the same
everywhere. The stage's background and text go through `--brain-bg` and `--brain-text`; the
minimap takes the same background. A test holds the text of every look at 4.5:1 or more on its
base and the files and notes at 3:1.

## Moving the view
The owner asked to pan. The camera got an optional `pan` (the point the camera looks at), moved
in the view plane by a right drag or two fingers on a touchpad, and clamped to 0.75 from the
middle (`PAN_LIMIT`), so part of the frame always stays in view. A double-click on empty space,
Home or 0 (while the canvas has the focus; Ctrl+0 stays the font reset) flies back to the first
view without a shift (`homeCamera`). A flight to a neuron (`aimAt`) centers it from any shift.
The context menu is suppressed only during and just after a right drag; elsewhere the app's
existing rule applies.

A wheel event cannot say whether it came from a mouse or a touchpad. Hangar decides per gesture
(`wheelIntent`): Ctrl (a pinch on a touchpad) zooms, a gesture that starts with a sideways delta in
pixels pans, anything else zooms; a gesture keeps its intent until a pause of 160 ms. Pinch steps
are small, so they count four times.

> [!question] Unverified
> The gesture rule and the pinch gain were checked with synthetic events only, not on real
> touchpads (Windows precision touchpad, macOS, Linux).

**Time of a file.** `project_brain` now sends `time` per file (seconds since the epoch, left out
when unknown). In a repository it is the newest commit among the last 400 that touched the file
(`git log --format=%x01%ct`, the same call as the shared-commit synapses, so no new process); a
file the history does not reach has none. Outside a repository it is the modification time of the
entry itself (`symlink_metadata`, no content read, no link followed). Files without a time sit at
the bottom of the helix. Folders have none.

> [!question] Unverified
> Behavior on a shallow clone (few commits, so most files have no time) was not checked.

## Search, today and the card
The owner asked for three things on 2026-12-05: a search that flies to what it finds, a quiet
sign of what moved today, and a card right at a neuron that passes the file on as context.

**Search that flies.** The matches are ranked by how well the neuron's own name fits
(`searchNeurons` in `src/brain.ts`): the name itself (with or without its extension), then a name
that starts with the query, then one that holds every word, then a path that does; within each,
files and notes before folders, shallow before deep. So typing a folder's name finds the folder
before its files (before, files always came first, and a folder could even fall behind the
200-match cap). Typing shows the best match: the camera turns toward it and comes a little closer
(`aimAt` in `src/brainCamera.ts`: yaw and pitch that put the neuron between the brain's middle and
the eye, the shorter way round, distance 2.1 or nearer if the person zoomed in), 0.8 s eased, and
the neuron fires once. The depth that stays sharp follows the match (`focus` on the camera), so
it is not blurred as a near point. Enter or the down arrow go to the next match, Shift+Enter or
the up arrow back, round the list (`stepMatch`); the head names the match shown (a button that
opens its card) and "2 of 12", read out as "name, match 2 of 12". The caption says which keys
step while there are several matches. While a match is shown or a card is open the idle turn
rests, so the neuron stays where the person looks. With reduced motion, power saving or a hidden
window the camera jumps instead of flying.

A first try came to `|p| + 1.3` brain units from the middle: for an inner neuron that is the zoom
limit, and the near neurons swelled into blots in the screenshot. 2.1 keeps the brain around the
match.

**What moved today.** Files and notes whose `time` falls on the local calendar day glow softly
after (`src/brainToday.ts`): a base glow of 0.24 that swells by 0.07 on its own slow phase while
the brain breathes and stands steady while it is still, below a search match (0.45) and far below
an impulse (up to 1). These steady glows (today, matches, the match shown at 0.85, the card's
neuron at 0.8) are kept apart from the impulses' activation (`render` takes a `base` beside the
pulse state, the brighter one shows), so they never count as movement and the big view keeps its
30 frames per second at rest. The day turns at local midnight (a timer per view, built from the
calendar, so a day with a clock change is 23 or 25 hours). The caption says "Changed today: N".
In a repository the time is the newest commit among the last 400, so a file changed but not yet
committed today does not glow; the files the agents are changing show as their thoughts anyway.

**The card.** A click on a neuron or a core opens a card right at it (`src/BrainNeuronCard.tsx`):
name, kind and folder, last change ("Changed 2 hours ago", `relativeTime`), connections, and the
sessions whose agent changed the file ("Being changed by Webhooks", from the local claims). The
loop reports where the neuron is drawn each frame (`onSelectedMove`), and `placeCard`
(`src/brainCard.ts`) puts the card above it, below when there is no room, on the side with more
room when neither fits, always inside the stage with 8 px to spare; its arrow stays on the neuron,
18 px away, and disappears when the neuron is zoomed out of view. The card follows a drag; a click
beside every neuron, a click outside the stage, Esc (also after a drag took the focus) and its X
close it. It is a non-modal dialog: once placed, its first action takes the focus, and closing it
gives the focus back to what had it. It keeps its neuron by path, so a graph read again keeps the
card, and closes when the file or the session is gone.

Its actions:
- "Pass on as context" types the path into a running agent session of this very folder, as the
  Files tab does (`insertPath` in `App.tsx`, `insertPathText`: `@path` relative to the session's
  folder, a folder with a trailing `/`), bracketed paste, no Enter; then that session shows and
  takes the keys. Several sessions: a chooser in the card, the active one first
  (`contextTargets`). Shells are left out, they would run the path.
- Without such a session the button reads "New session with this file" (or folder): the program
  started last if it is an agent, else the first agent that can start (`newSessionProgram`); it
  starts privately in the project's folder, and once its input line is up the path is typed in,
  without Enter, as a handover is. A path is one line, so it is typed even without bracketed
  paste. Without any agent program the button is not offered.
- "Open" for files and notes while a session of the folder runs (the viewer belongs to a
  session); "Go to session" on a core. The project's own folder has no context action.

No new backend command: the paste path, the session start and the viewer all existed.

## Consequences
- No dependency, no notices change. The renderer is ours to keep working: context loss and
  shader compile failures fall back to the quiet hint.
- The main window names a folder for a brain, but the backend reads only folders it knows
  (sessions, favorites, recent places) and checks them as above; the panel and viewer windows do
  not hold the command.
- The canvas is `role="img"` with a summary; keyboard users reach the files through the search.
- Every neuron and core opens a card on a click; a click no longer opens a file at once, the
  card's "Open" does.

## Evidence
- `cargo test brain` (16 tests): limits, skipping, link parsing and resolving, history parsing,
  pairs of files changed together in a real git repository, no read through folders, the folder
  check (files, missing, relative, drive root, home folder) and one read per folder.
- `src/brain*.test.ts` (44 tests): graph checks, search, colors, layout bounds and determinism,
  the camera distance for narrow views, impulse rules, rest rules and frame rates, claims to
  neurons, projects to choose, docking, undocking and the stored dock, the minimap's state, the
  WebGL2 probe, "still being read" then a graph, and the graph kept while a folder is read again.
- Measured 2026-12-05 in Node 24 (vitest): layout of 1500 neurons and 4496 synapses 57 ms once,
  one impulse step with 160 impulses 0.09 ms. In Chrome on the README mock (54 files, 17 notes):
  the big view ran at 60 frames per second without a frame over 17 ms. The docked minimap drew 88
  frames in 5 s (about 18 per second) while impulses still counted as movement; since they no
  longer do, it drew 8.8 frames per second (6 s, two agents working, dark and light), measured
  in the review with software WebGL.
- Shapes, measured 2026-12-05 in Node (vitest), layout of 1490 neurons, best of five: brain
  38 ms, galaxy 39, tree 39, sphere 2, helix 31, nebula 105 (worst run 133). Looked at in Chrome
  on the README mock, every shape light and dark, big and as minimap, and a glide from brain to
  sphere (with reduced motion the first frame is already the sphere).
- Search, today and the card (2026-12-06): `src/brain.test.ts` (ranking, stepping),
  `src/brainCamera.test.ts` (the neuron lands in the middle of a projected view, closer never
  farther, the short way round), `src/brainToday.test.ts` (local day, a minute before midnight,
  folders left out, midnight timer), `src/brainCard.test.ts` (placement above, below, at the
  edges, out of view and in a too small stage; targets; the program to start; who works on a
  file). Looked at in Chrome on the README mock (five files changed "today" on the mock's clock),
  dark and light: the flight centers the match, the card follows a drag, Esc and the X close it
  and give the focus back, Enter and the arrows step through the matches, and "Pass on as
  context" typed `@docs/guides/testing.md ` into the active Claude Code session.
- Production build (2026-12-06, with the search flight, today's glow and the card): the brain's
  lazy chunks are the views at 51.2 kB (17.3 kB gzip) and the shapes at 23.2 kB (8.8 kB gzip);
  the main chunk holds only the buttons, the dock section, the dock rules, the WebGL2 probe and
  the rule that picks the program for a new session from the card (`newSessionProgram`).
- Shapes, designs and panning (2026-12-08), measured in Node (vitest), layout of 1491 neurons
  and 2960 synapses, best of five: city 2.2 ms, solar system 1.5, coral 34.3, mycelium 1.3,
  crystal 0.8, constellations 1.4, atom 1.1, swarm 0.8 (brain 41.8 and nebula 159.5 in the same
  run). Tests: `src/brainShapes.test.ts` (every shape in the frame from 24 sides, its own dust in
  the frame and the view, city heights, solar orbits by activity, coral above the floor, flat
  mycelium and sky, crystal tips, constellation groups, atom shells, the swarm's clearing),
  `src/brainFormParts.test.ts`, `src/brainDesigns.test.ts` (the table, contrast per look, the
  palette keeps the state colors, heat by age), `src/brainCamera.test.ts` (pan under the pointer
  from several sides, the limit, home the short way, a flight from a shifted view, the wheel
  intent), `src/shortcuts.test.ts` (Home and 0, not Ctrl+0), `src/settings.test.ts`. Looked at in
  headless Chrome on the README mock: all fourteen shapes and all seven designs, dark and light,
  the settings tiles and a narrow pane; the console stayed clean.
- Nebula fix (2026-12-08, found in review): 1480 files in one folder below a chain of 11
  folders, without synapses, gave 4476 coordinates NaN or Infinity after 13 s, because the
  folder's 1480 tree springs threw it past its files further every round. Each neuron's step per
  round is now held to 0.12 and neurons on the same spot part along a direction of their own;
  the same graph lays out finite in about 0.2 s (`src/brainShapes.test.ts`). A design lifts a
  state color that would fade into its ground to 3 : 1 (`readableOn`); the theme's colors stay
  wherever they already show.
