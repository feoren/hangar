---
title: "Measurement: where local model servers keep a model (VRAM, RAM, disk)"
type: source
tags: [models, local-llm, ollama, lm-studio, llama-app, strata, unsloth, magnitude, vram, measurement, windows]
sources: []
raw: raw/2026-12-22-memory-split-measurement.md
url: https://docs.ollama.com/faq
retrieved: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
---

# Measurement: where local model servers keep a model (VRAM, RAM, disk)

Ollama measured on Windows 11 with an RTX 4070; the other five read from their documentation and
source (`raw/2026-12-22-memory-split-measurement.md`).

## Key points
- **Ollama 0.40.25** (measured): `/api/ps` gives `size`, `size_vram` and `context_length`. The rest
  of `size` is RAM: 5.40 GB all on the card, 2.19 of 5.88 GB with 10 of 29 layers, 0 of 5.50 GB
  without the card. With everything on the card, small host buffers (about 280 MiB) count as VRAM.
  It loads without mapping the file, so nothing lies on the disk.
- The context decides the need: 0.5 GB of file took 5.4 GB at the default context of 40960 tokens.
- **LM Studio:** the load configuration names the context length, not where the model lies.
- **llama.cpp's server:** only the router with `--models-memory-margin` reports it, per device and
  for the host. On its own it fills the devices first (`--fit on`).
- **Strata:** may read experts from the SSD; reports no bytes per place.
- **Unsloth:** reports the GPU's part of the active model only, not the part in RAM.
- **Magnitude:** each assessment says how the weights are placed on device, host and disk; a loaded
  model has its allocation per memory domain, the device first [UNVERIFIED on a loaded model].

## Significance for Hangar
The basis of the split shown for each local model: [[local-model-fit]],
[[0022-models-and-local-llm-servers]].
