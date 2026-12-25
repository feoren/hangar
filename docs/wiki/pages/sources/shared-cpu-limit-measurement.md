---
title: Shared CPU limit measurement
type: source
tags: [resources, windows, job-object, cpu, measurement]
sources: []
raw: raw/2026-12-25-shared-cpu-limit-measurement.md
url: ""
retrieved: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
---

# Shared CPU limit measurement

Own measurement on Windows 11 (10.0.26300, 24 logical processors).

**Key points.**

- A hard CPU rate on an outer Job Object holds for the inner jobs together: a cap of 25 % gave
  22.9 %, a cap of 10 % gave 10.4 %, split about evenly between two equally busy sessions.
- It takes effect on running processes, can be changed and lifted at any time.
- Order matters: a process joins the outer job first, then its empty session job.
- Closing the outer job ends nothing. A breakaway needs the session's job to allow it and then
  leaves both.
- A program from the Microsoft Store starts in a job of its package. It cannot join an outer job
  other programs are in, and when it joins first, it pulls the later ones into its own job. A rate
  on its session's job alone does hold.

**Significance for Hangar.** Basis of [[0053-resource-limits]].
