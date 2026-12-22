---
title: "Measurement: downloading and removing models with Magnitude 0.3.48"
type: source
tags: [models, local-llm, magnitude, install, measurement, windows]
sources: []
raw: raw/2026-12-22-magnitude-download-measurement.md
url: https://github.com/magnitudedev/magnitude
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# Measurement: downloading and removing models with Magnitude 0.3.48

Magnitude's command line tool run on Windows 11 against its own service in a test folder
(`raw/2026-12-22-magnitude-download-measurement.md`).

## Key points
- `search`, `show`, `pull`, `list`, `cancel` and `rm` cover the whole cycle with `--json`; errors
  are `{"error":{"code","message"}}` on stderr.
- `pull` returns at once; the progress and the tuning that follows are read from `list`.
- `cancel` discards the partial download.
- `rm` deletes only Magnitude's own copy of a model it downloaded; a model found elsewhere is only
  hidden. `models list --json` tells them apart by `origin` (`Added` with a commit, or `Found`);
  `/inference/v1/models` carries `owned_by`.
- Beside the desktop app the "Magnitude CLI" folder holds only a launcher.
- Not measured: failures midway, the launcher, macOS, Linux.

## Significance for Hangar
[[model-install]] offers download and removal for Magnitude through this tool
([[0022-models-and-local-llm-servers]]).
