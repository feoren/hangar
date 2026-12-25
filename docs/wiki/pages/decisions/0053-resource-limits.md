---
title: "0053: Limits for CPU and memory of all sessions"
type: decision
status: accepted
tags: [resources, limits, cpu, memory, job-object, settings, windows]
sources: ["[[shared-cpu-limit-measurement]]"]
created: 2026-12-25
updated: 2026-12-25
---

# 0053: Limits for CPU and memory of all sessions

Status: accepted (2026-12-25).

## Context

Several agents that build at once can take the whole computer. The owner wants to choose a limit for
CPU and memory in the settings, from steps or as an own value.

## Options

- **One limit per session:** ten sessions at 25 % still take everything.
- **One limit all sessions share:** says what stays free for the person. Chosen.
- **Lower process priority instead of a cap:** the computer stays usable, but fans and heat do not
  change, and no value can be chosen.
- **A hard memory limit:** allocations fail, and compilers and agents abort halfway. Rejected; a
  warning instead.

## Decision

- **CPU** (`proctree.rs` `LimitGroup`): one Job Object around the Job Objects of all sessions, with
  a hard CPU rate in percent of the whole machine. Every session joins it at its start, also without
  a limit, because a running process cannot be moved under it later. A change applies at once.
- The outer job neither ends processes nor holds a daemon that may leave its session's job
  (`job_breakaway`), so nothing stays throttled after Hangar has gone.
- **Microsoft Store programs** (PowerShell from the Store, for one) start inside a job of their
  package. Joined to the outer job first, they would pull every later session into that job;
  joined later, Windows refuses them. They stay outside, and the job of their session carries the
  same cap on its own. The same holds for any program that cannot join.
- **Memory** (`resource_limits.rs`): while a limit is set, one thread sums the memory of all sessions
  every 10 s. Above the limit the window shows a notice once; it goes when the sum falls below 90 %
  of the limit. Nothing is stopped.
- **Steps:** 75, 50 and 25 % of the computer, or an own value: 10 to 99 % CPU, memory in GB from 0.5.
  Both limits are off by default.
- **Storage:** `resource-limits.json` in the local app data folder, read before the window
  restores a session. Not in `localStorage`, which the viewer windows share, and not in the settings
  sync, since the values belong to one computer.
- **Names:** `resource_limits` in code, because `session_limits` already means the providers' usage
  limits.

## Consequences

- **CPU limit on Windows only.** Linux and macOS do not offer it. Linux could use cgroups v2, but
  Hangar would have to move itself and its sessions into groups of its own below a delegated one;
  macOS has no public cap for a process tree.
- Programs in WSL and Docker run in services of their own, outside every session's tree: neither
  limit covers them. The settings say so.
- The test runs of the arena and Hangar's own short helpers (git, version checks) are no sessions
  and are not capped.
- With a session of a Store program all sessions together can use more than the limit: each such
  session has the full cap for itself. The settings say so.
- If Hangar itself runs inside a job (started from a terminal, as in development), only packaged
  programs are recognized as foreign; another program with a job of its own could still join.
- Memory is the sum of the working sets. Pages shared between processes count several times, so the
  sum tends to be high; pages Windows has written out do not count, so under memory pressure it can
  be low and the warning late ([UNVERIFIED], not measured).
- Qwen Code and Cline let a tool run when Hangar's approval hook answers too late. A tight cap can
  slow the agent in the seconds left for that ([UNVERIFIED], not measured); hence no value below
  10 %.
- Builds take longer under a cap. Hangar does not set `CARGO_BUILD_JOBS` or the like: it would
  change builds without the person seeing why.

> [!question] Unverified
> The Linux and macOS statements come from general knowledge, not from a source or a measurement.

## Evidence

[[shared-cpu-limit-measurement]]; tests in `proctree.rs`, `resource_limits.rs`, `tests/pty.rs`.
Contract: [[session-resources-and-phone-push]].
