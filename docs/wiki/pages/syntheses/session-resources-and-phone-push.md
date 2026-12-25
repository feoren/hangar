---
title: Session resources and push to the phone
type: synthesis
tags: [sessions, resources, system-bar, process-tree, notifications, push, keychain, contract]
sources: ["[[system-usage-measurement]]", "[[shared-cpu-limit-measurement]]", "[[launcher-entry-and-macos-usage-reading]]"]
created: 2026-11-12
updated: 2026-12-25
---

# Session resources and push to the phone

Two small features of 0.6.0 that share one idea: the backend owns the system access (process
trees, keychain, network), the window decides when to ask and what to show.

## Resources per session

**What it shows.** A session row has three lines: the title line; the short state with its
duration and where the session runs (`working · 3 min · hangar · main`, the folder and branch give
way first); and the load of the session's whole process tree (the PTY child and everything it
starts) followed by the run time and the context meter: `CPU 12 % · RAM 340 MB · GPU 30 % 1.2 GB ·
2 h`. The GPU part appears only while the tree has GPU load or dedicated GPU memory above zero.
With the setting off, before the first reading or for an ended session the load part is absent;
when the run time and context meter are absent too, the third line is gone (`:empty`), no gap.
In a narrow row the third line gives way in a fixed order, by container queries on
`.session-text` with `:has()` for the parts present: first the context meter's token count, then
its bar down to a 12 px stub, then the names CPU, RAM and GPU give way to small icons (screen
readers keep the names). If that is still too wide, whole parts wrap out of sight from the end
(`.session-facts` wraps inside a one-line box): a part shows whole or not at all, and the context
share always stays. Measured at 305, 320, 400 and 505 px, plain and project rows, typical and
widest values: no overflow, nothing cut (raw/2026-11-13-session-row-layout-measurement.md).
The session peek (resting the mouse on a row) no longer repeats the numbers, since the row shows
them; it keeps the outlier note. A session that is an
outlier gets a small gauge mark in its title line, in the warning color; the peek and the screen
reader text say why. Session rows have no tooltip, neither on the row nor on the context meter
or the marker dot inside it: what a row only marks (overlap, gate off, exit code, outlier,
dev server address, program and version) is spelled out in the peek (`peek.ts`
`peekNotes`), and the screen reader labels carry the same. A session on screen anyway (active or
in a pane) peeks too, then without terminal lines (`peekShows`). Setting `showResources` (Settings > Attention >
Resources, default on) also controls the system bar below; off, the window never asks.

**Contract.**

| Layer | Name | Shape |
| ----- | ---- | ----- |
| Command (main window only) | `session_resources` | `() -> SessionResources[]` |
| Rust | `resources::SessionResources` | `{ id, cpu: number \| null, memory: number, gpu: number \| null, gpuMemory: number \| null, outlier: boolean }` (camelCase) |
| TS | `resources.ts` `parseResources` | the same, per session id; missing GPU fields read as `null`, malformed answers are dropped whole |

- `cpu` is the share of the whole machine in percent (0 to 100, one decimal), like the task
  manager: CPU time used since the previous answer divided by wall time times logical processors
  (`std::thread::available_parallelism`). `null` on a session's first answer.
- `memory` is the resident memory (working set) in bytes of the processes alive now.
- `outlier`: the tree keeps at least `BUSY_CORES` (0.9) processors' worth of CPU time busy for
  `CPU_SUSTAIN` (30 s) without a break, or holds more than `MEMORY_LIMIT` (4 GiB). Core
  equivalents, not the displayed share: on 16 processors a runaway single-threaded loop is only
  6 % of the machine but a whole core for a long time. The stretch starts at the previous reading;
  after a pause (window hidden) the use is the average over the pause.
- `gpu` is the busiest GPU engine counting only the tree's processes (their shares summed per
  engine, like the machine's load below), percent with one decimal; `gpuMemory` the tree's
  dedicated GPU memory in bytes. Both `null` when no process of the tree has a counter instance,
  and always `null` on macOS ([[gpu-readings]]).
- An answer younger than `CACHE_FOR` (1 s) is repeated without reading again.

**GPU reading** (`src-tauri/src/gpu.rs`, `GpuMonitor`; Windows below, Linux and macOS in
[[gpu-readings]]). One PDH query, opened on the
first reading and kept open, with three counters added through `PdhAddEnglishCounterW`:
`\GPU Engine(*)\Utilization Percentage` (instances `pid_<n>_luid_..._phys_<p>_eng_<e>_engtype_<t>`),
`\GPU Process Memory(*)\Dedicated Usage` (instances `pid_<n>_luid_..._phys_<p>`) and
`\GPU Adapter Memory(*)\Dedicated Usage` (instances per adapter, summed). Only the engine counter
is required; without a memory counter its numbers stay `null`. The snapshot is shared by
`session_resources` and `system_usage` and cached for 1 s, so the two polls never collect twice
within a second; one collection took about 3 ms with 26 processes on the GPU (`reads_this_machine`).
The tree's process ids come from the Job Object's process list (`TreeUsage::processes`, only ids
confirmed in the job by `IsProcessInJob`); on Linux from the same `/proc` pass. Linux reads DRM
fdinfo per process and amdgpu or `nvidia-smi` per machine, macOS the IOAccelerator statistics per machine
only ([[gpu-readings]]).

**Polling, not events.** `useSessionResources.ts` asks every `RESOURCE_POLL_MS` (2 s) and only
while the setting is on, `document.visibilityState` is `visible` and at least one row listens.
Chosen over a backend thread with events because the window knows all three conditions; a thread
would need them pushed in and would sample for nobody. Rows read the store through
`useSyncExternalStore`; unchanged numbers keep their object, so only changed rows re-render.

**Sampling** (`proctree::usages`, `SessionManager::tree_usages`). The trees are `Arc<ProcTree>`:
cloned under the session lock and asked after it is released, so a slow read never holds up the
sessions. A closed session still has its job ended by `Runtime::kill`; the last clone only closes
the handle.

- Windows: the session's Job Object. `QueryInformationJobObject(JobObjectBasicAccountingInformation)`
  gives `TotalUserTime + TotalKernelTime` (100 ns units, includes processes that already ended, so
  it never shrinks); `JobObjectBasicProcessIdList` gives the ids alive now, and the working sets
  come from `K32GetProcessMemoryInfo` with `PROCESS_QUERY_LIMITED_INFORMATION` (windows-sys feature
  `Win32_System_ProcessStatus`). A process whose id was listed but that is no longer in the job
  (`IsProcessInJob`, the id went to another process) is skipped. Checked by
  `tree_usage_of_a_running_session` in `tests/pty.rs`.
- Linux: one pass over `/proc/<pid>/stat` for all sessions, summed by field 6 (session id). The
  session and not the process group, because an interactive shell puts each job into a group of
  its own; portable-pty starts the child as session leader. CPU is `utime + stime + cutime +
  cstime` (a child's times move to its parent once waited for), memory `rss * page size`. The
  parser is tested on every platform; the `/proc` pass itself is not run in CI on Windows.
- macOS and other systems: no reading, the window shows nothing.

> [!question] Unverified
> The Linux path has not run on a Linux machine yet (written against proc(5)); macOS reports
> nothing until a `proc_pidinfo` based reader exists.

**No new dependency.** `sysinfo` would cover all platforms but is not in the tree and pulls a
large Windows API surface; the Job Object Hangar already holds per session answers both questions
on Windows with one more `windows-sys` feature.

## Limits for all sessions

Decision and reasons: [[0053-resource-limits]]. Settings > General > Performance and costs.

| Layer | Name | Shape |
| ----- | ---- | ----- |
| Command (main window only) | `resource_limits` | `() -> { limits: { cpuPercent, memoryMb: number \| null }, cpuSupported: boolean, memoryTotal: number \| null }` |
| Command (main window only) | `save_resource_limits` | `({ limits }) -> null`; rejects with a text when the limit is out of bounds, cannot be set or cannot be stored, and then keeps the old one |
| Event to the main window | `session-memory-changed` | `{ over: boolean, used: number, limit: number }` in bytes, only when the sum crosses the limit |
| TS | `resourceLimits.ts` | `parseLimitsView`, `parseMemoryState` |

`cpuPercent` is 10 to 99 percent of the whole machine, `memoryMb` 512 MiB to 16 TiB in MiB; `null` is
no limit.

## System bar

**What it shows.** One row (24 px, as tall as a group header) above the New session group:
`CPU 23 %`, `RAM 61 %`, `GPU 8 %` of the whole machine. RAM and GPU add the amount in use
(`RAM 62 % 19.8 GB`, `GPU 30 % 3.1 GB` dedicated memory) from a 285 px wide bar on, that is in
every sidebar from its 305 px minimum (container query; RAM and GPU tiles get 3 parts of the row,
CPU 2), and always in the tile's tooltip and screen reader text (`19.8 GB of 31.9 GB`). Measured
in all 12 languages at 305, 320, 400 and 505 px (raw/2026-11-13-session-row-layout-measurement.md). The total dedicated GPU memory is not shown: PDH has no
counter for it and DXGI would need another API surface. Each gauge is a small tile whose
background is a sparkline of the last minute (41 readings at 1.5 s) that slides one reading to the
left over each poll interval, with the name on the left and the share on the right on top. With
`prefers-reduced-motion` the sparkline gives way to a still bar along the tile's bottom edge.
Measured headless in Edge with Segoe UI (raw/2026-11-12-system-bar-layout-measurement.md): at 200, 272 and 560 px sidebar width, "100 %" in all 12
languages fits every tile without overflow (`scrollWidth == clientWidth`, at least 3 px between
name and value at 200 px; sparkline 60 px wide at 200 px, 84 px at 272 px). A gauge turns
to the warning color from 85 %. A value the platform cannot give is `null` and its gauge is
hidden; with no value at all the row is gone. Not shown in the collapsed rail. Screen readers get a
group "System load" with one text per gauge; the graphs are `aria-hidden`.

**Contract.**

| Layer | Name | Shape |
| ----- | ---- | ----- |
| Command (main window only) | `system_usage` | `() -> SystemUsage` |
| Rust | `system_usage::SystemUsage` | `{ cpu, memory, gpu: number \| null }`, percent 0 to 100, one decimal; `{ memoryUsed, memoryTotal, gpuMemory: number \| null }` in bytes |
| TS | `systemUsage.ts` `parseSystemUsage` | the same, clamped; missing amounts read as `null`, malformed answers are dropped |

**Polling.** `useSystemUsage.ts` is one store for all three gauges. It asks every
`SYSTEM_POLL_MS` (1.5 s) only while the setting is on, the window is visible and the bar is
mounted. Each reading moves the histories on; a reading equal to the last one is not published, so
React does not render for it. The backend caches an answer for 1 s (`CACHE_FOR`) and holds its
lock while reading, so concurrent callers share one reading.

**Same setting as the session resources.** `showResources` controls both rather than a second
switch: both are load numbers that poll the backend, and someone who does not want one rarely
wants the other. Fewer controls; the label became "Show CPU, memory and GPU".

**Sampling** (`src-tauri/src/system_usage.rs`).

- CPU: busy share of all processors between two readings, `(total - idle) / total` over the
  deltas; `null` on the first reading or when a counter goes backwards. Windows `GetSystemTimes`
  (kernel time includes idle); Linux `/proc/stat` aggregate line, idle is `idle + iowait`, total
  the first eight fields (guest time is already part of user time).
- Memory: `(total - available) / total`. Windows `GlobalMemoryStatusEx` (`ullTotalPhys`,
  `ullAvailPhys`; windows-sys feature `Win32_System_SystemInformation`); Linux `/proc/meminfo`
  `MemTotal` and `MemAvailable`.
- GPU on Windows: from the shared GPU reading above (`gpu.rs`), whose engine counter is
  `GPU Engine(*)\Utilization Percentage`, added with `PdhAddEnglishCounterW` so the path resolves
  on every display language (windows-sys feature `Win32_System_Performance`); the GPU memory is
  the adapters' dedicated usage summed. The counter is a rate:
  the first collection only sets the baseline, so the first answer has `gpu: null`. Instance names
  look like `pid_1234_luid_0x0_0xD1B5_phys_0_eng_3_engtype_VideoDecode`; `GpuSnapshot` sums the
  processes per engine (luid, phys, eng) and takes the busiest engine, capped at 100. Chosen over
  "sum of the 3D engines" because the task manager reads the same counters this way: a video
  decode or compute job on its own engine shows as load while 3D is idle. Without the counter (no
  WDDM 2.0 driver) the query is given up for good and the GPU stays `null`.
- GPU on Linux and macOS: from the same shared reading ([[gpu-readings]]); `null` where the
  machine has no source (an Intel GPU on Linux, a Mac without accelerator statistics).
- CPU and memory on macOS ([[launcher-entry-and-macos-usage-reading]]): CPU from
  `host_statistics(HOST_CPU_LOAD_INFO)`, idle the `CPU_STATE_IDLE` ticks, total all four
  (`cpu_times_from_ticks`); memory total `sysctl hw.memsize`, in use as Activity Monitor's
  "Memory Used" counts it, app memory (internal minus purgeable pages) plus wired plus compressed
  pages from `host_statistics64(HOST_VM_INFO64)`, so file cache counts as available like
  `MemAvailable` (`mac_available_memory`). `mach_host_self` is asked once (each call adds a port
  reference).
- Session trees on macOS (`proctree.rs`, `darwin::members`): one `proc_listallpids` pass with
  `proc_pidinfo(PROC_PIDTBSDINFO)` for the parent and `getsid` for the session; a tree is every
  process of the child's session plus every descendant of the child (so a helper that started a
  session of its own still counts). CPU is `proc_pid_rusage(RUSAGE_INFO_V2)` own plus reaped
  children's user and system time, converted from Mach time units with `mach_timebase_info`;
  memory is `ri_resident_size`, like RSS on Linux.

> [!question] Unverified
> No Mac was measured. That `rusage_info` times count Mach time units (125/3 ns per unit on Apple
> silicon), that `getsid` answers for processes of other sessions of the same user, and that the
> "Memory Used" formula matches Activity Monitor are assumptions; the descendant walk keeps a tree
> complete if `getsid` fails.

**Measured** ([[system-usage-measurement]]): one reading with 806 GPU engine instances took about
2 ms; `Get-Counter` on the same counter, grouped by engine the same way, agreed within a couple of
percent a moment later.

> [!question] Unverified
> Agreement with the task manager's GPU figure has not been compared side by side; the method
> follows how it is commonly described (busiest engine). The Linux path is tested only through
> its parsers.

## Push to the phone

**What it does.** Opt-in. Settings > Attention > To your phone: the service (Off, ntfy, Pushover),
its address or keys, three switches and "Send test". Default off; nothing leaves the machine before
a service is saved. Out of the box only what needs the person goes out: **a question or an
approval** (`asks`) and **a program that failed** (`failed`). A finished turn (`waiting`) or a
program that ended well (`done`) stays quiet until "Session is done" is switched on; that one
switch sets both (`withChoice`, `choiceChecked` in `phonePush.ts`); `waiting` and `done` are
always equal, in the backend and in the form. The form offers three switches, not four, because
a person does not tell a finished turn from a finished program.

**When a push goes out** (`phonePush.ts` `PushScheduler`, `App.tsx` attention listener):

- One place decides the pushes: an effect in `App.tsx` over the **derived** attention and reasons
  (after `withGate` and `withPermission`) and the sessions, which calls `pushEventsFor` and then
  `pushes.change` per session. The output tracker alone only knows `quiet`, `bell` and `exit`;
  `gate` and `permission` exist only in the derived state, so deciding in the tracker's listener
  would never see a decision or a dialog. Placeholders, update sessions and a session that goes on
  with a queued message (`pushContinuing`, set by the listener) are silent.
  `pushFactsFor` builds the facts and calls `withGate` and `withPermission` itself (tested, so
  dropping a wait source turns the tests red). The derived view also marks the session the person
  looks at, which the tracker never does; so the sender holds a due push back when the window is
  watched and the session is shown (`pushHeldBack`).
- `pushEventFor`: attention while running is `asks` when its reason is a bell, a permission
  dialog or a decision at the gate (`asksSomething`, the same reasons that give a row the "asks"
  chip, `sessionChip.ts`), else `waiting` (the turn ended, the prompt waits); attention after an
  exit with code 0 is `done`, any other exit is `failed`; working and resting send nothing.
  Attention itself is only reported while the user does not look at the session (`attention.ts`).
  A state that turns from `waiting` into `asks` replaces the pending push like any other change.
- The state must last `PUSH_DELAY_MS` (60 s); another state before that replaces it, the same
  state again changes nothing. One stretch of a state is one push at most. A closed session forgets
  its pending push. Placeholders and update sessions never push.
- Quiet hours (`quietHours.ts` `isQuietTime`) and attention off hold every push back; nothing is
  sent later.
- The backend adds its own limits, counted on the attempt so failures do not retry: at most one
  push per session every `MIN_GAP` (30 s), at most `MAX_PER_MINUTE` (10) pushes in any minute in
  all (tests included), and at most one test every `TEST_GAP` (5 s).
- A decision at the agent gate raises attention with the reason `gate` (the row shows the "asks"
  chip), so it is an `asks` push too.

**Contract.** All commands main window only (`tests/contract.rs`).

| Command | Arguments | Answer |
| ------- | --------- | ------ |
| `push_settings` | none | `PushView` |
| `push_save` | `input: PushInput` | `PushView` |
| `push_test` | `text: string` | nothing |
| `push_session` | `id`, `event: "asks" \| "waiting" \| "done" \| "failed"`, `template: string` | `boolean` (false: none due) |

- `PushView`: `{ provider: "off" \| "ntfy" \| "pushover", ntfyUrl, includeTitle, events: {
  asks, waiting, done, failed }, ntfyToken: boolean, pushoverUser: boolean, pushoverToken: boolean }`;
  the last three say whether a secret is stored, never its value.
- `PushInput`: the same settings plus `ntfyToken`, `pushoverUser`, `pushoverToken` each `null`
  (keep), `""` (remove) or the new value. A chosen provider must be complete (ntfy address, or both
  Pushover keys); everything is checked before anything is written. `PushInput` has no derived
  `Debug` (its own names a secret only as `<redacted>`) and wipes its secrets when dropped.
- The ntfy token is bound to the origin (`scheme://host:port`) it was entered for
  (`ntfyTokenOrigin` in `push.json`). Keeping it while the address moves to another origin is
  refused (`tokenOrigin`), and a send refuses it too if the file was changed by hand; the form
  asks for the token again or its removal (`needsTokenAgain`).
- Without a token the topic must be at least `MIN_OPEN_TOPIC_CHARS` (16) long (`weakTopic`): an
  open topic is readable by anyone who guesses it. The form offers a random topic of 128 bits as
  base64url (22 characters, `randomTopic`).
- Errors reach the window as a kind string (`PushError::kind`): `invalidUrl`, `invalidToken`,
  `invalidKey`, `incomplete`, `keychain`, `storage`, `network`, `unauthorized` (401, 403),
  `rejected`, `task`, `tokenOrigin`, `weakTopic`, `invalidTemplate`, `unknownSession`,
  `rateLimited`. Network error texts are dropped, they may name the topic.
- The message is built in the backend. The window sends the translated sentence with one `{name}`
  (`push.asks`, `push.waiting`, `push.done`, `push.failed` in `src/i18n/`, at most 160 characters, no control
  characters); the backend fills in the program and its running number among the sessions of that
  program, "Claude Code (3)" (`push::session_names`), and refuses an unknown session id. The
  session's name, which may come from the first prompt, goes out only with the opt-in
  `includeTitle` ("Send session names"). Never terminal content; control characters are stripped
  and the text is cut at 200 characters.

**Events in `push.json`.** `Events` reads through `StoredEvents` (`push.rs`): a file from before
`asks` existed has `waiting` for a question and a finished turn alike, so it reads as `asks` = the
old `waiting`, "finished" (`waiting` and `done`) off for existing users too, and `failed` as
stored. A file that has `asks` keeps `asks` and `failed` as the person made them and reads
`waiting` and `done` as one value (on if either is). Missing fields fall back to the defaults
above. Tests: `only_what_needs_the_person_is_sent_out_of_the_box`,
`a_file_from_before_questions_were_told_apart_keeps_questions_and_stops_finished`,
`a_file_that_knows_questions_keeps_the_choices_and_finished_is_one_switch`; in the window
`pushEventsFor` (gate, dialog, back to the tracker's event, one message per repeated question).

**Storage.** `push.json` in the config folder holds provider and events. The ntfy address (its
topic is a secret on a server without access control), the ntfy access token and both Pushover
keys live only in the OS keychain, service `hangar-push`, accounts `ntfy-url`, `ntfy-token`,
`pushover-user`, `pushover-token` (the existing `secrets::KeyringStore`), apart from the profile
secrets so no profile variable shares an entry. The window sees the address with the topic cut
to four characters and four dots; sending that text back unchanged keeps the stored address. An
address an older Hangar wrote into `push.json` moves to the keychain on start (third security
review, L4).

**Sending** (`push::deliver`): one POST, reqwest with rustls (already in the tree), `https_only`,
no redirects (a redirect could carry the token elsewhere), 10 s total time limit, no retries.

- ntfy: `POST <address>`, body the message (`text/plain; charset=utf-8`), header `Title: Hangar`,
  `Authorization: Bearer <token>` when a token is stored. The server's cache stays on on purpose:
  `Cache: no` would deliver only to subscribers connected at that moment, and `since=` or `poll=1`
  would not return the message later (ntfy docs, "Publishing", sections "Message caching" and
  "Message title", https://docs.ntfy.sh/publish/, retrieved 2026-11-12), so a phone that polls (the
  iOS app) could miss every push. The text names only program and number unless the user opts in.
- Pushover: `POST https://api.pushover.net/1/messages.json`, form `token`, `user`, `title`,
  `message`.
- The ntfy address: https, a host, no user info, query or fragment, a topic of `[-_A-Za-z0-9]`
  (1 to 64, as ntfy's "Picking a topic" states) as the last path segment (a server may sit under a
  path prefix). The same check runs in the form (`isNtfyUrl`).

> [!question] Unverified
> The Pushover key format (letters and digits) follows Pushover's documentation as remembered, not
> a fetched page. No real push was sent while building this. Tests run against a local plain-HTTP server with a
> test-only client.
