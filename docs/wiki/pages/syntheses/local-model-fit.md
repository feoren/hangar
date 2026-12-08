---
title: Traffic light for local models (does it run on this PC)
type: synthesis
tags: [models, local-llm, ollama, lm-studio, llama-app, strata, gpu, vram, hardware]
sources: ["[[0022-models-and-local-llm-servers]]", "[[gpu-readings]]"]
created: 2026-12-07
updated: 2026-12-08
---

# Traffic light for local models

Next to each local model in the model menu ("New session" > program > models) a light says whether
the model runs on this computer. Always three things together, so it reads without colors: dots,
color and a word. Code: `src-tauri/src/model_fit.rs` (the arithmetic), `src-tauri/src/hardware.rs`
(the memory of the machine), `src-tauri/src/local_llm.rs` (sizes and `rate_models`),
`src/modelFit.ts` (words and tooltip), `src/ModelMenu.tsx` (the row), `src/modelMenuRows.ts`
(order, filter, short names).

## The menu row (since 2026-12-08)

Each source is a group with its mark (the server's logo, a globe for cloud models) and a line
above it. A local model's row: its name, "loaded" as an outlined tag of its own, the size on disk
(`size` of `local_llm_status`, written like the download sizes: MB below 1 GiB, else GB rounded
up), then the colored dots plus the word in fixed widths, so sizes and lights line up. A name
longer than 38 characters is cut in the middle (`hf.co/unsloth/Qwen…GGUF:Q4_K_M`); screen readers
and the tooltip get the whole name. Order inside a local group: smooth, slow, unknown, too big,
then by name with numeric collation (`qwen3:8b` before `qwen3:14b`). The program's own and cloud
models keep their source's order. From ten models in the flyout on, a filter field sits at the
top: typing on a row goes into it, Down arrow moves to the first row, Up arrow on the first row
back, Escape empties it before it leaves; a group without a match disappears with its own rows,
the quick picks hide while filtering. "Add model …" ends each group that can take one, with a
plus and in the accent color.

| Stop | Dots | Word (en) | Meaning |
| --- | --- | --- | --- |
| green | ●●● | Smooth | the need fits into the largest dedicated video memory (VRAM) |
| yellow | ●●○ | Slow | fits into VRAM plus RAM; layers run on the CPU, much slower |
| red | ●○○ | Too big | larger than VRAM and RAM together; runs barely or not at all |
| unknown | ? (grey) | Size unknown | the model's size or the hardware is not known; no number is made up |

Apple Silicon has one shared memory: only green or red (see below). The tooltip names the numbers
(need, VRAM, RAM) and says that it is an estimate.

## The calculation

Need = model file + a buffer of 15 percent of the file, at least 1 GiB, for the key/value cache
of a conversation of about 16k tokens and the runtime. Total sizes, never the free memory: what
is free now says nothing about what the model may use once other programs close.

The exact cache would be `2 * layers * context * kv heads * head dim * 2 bytes` (keys and values,
16-bit), but no list endpoint Hangar reads gives layers and heads, so it is not computed; add it
together with a source of the shape (see "Not decided here"). The percentage and the minimum are
assumptions, not measurements; they are constants in `model_fit.rs`. With several graphics
cards (a hybrid laptop) the one with the largest dedicated memory counts. Without a graphics card
found, VRAM is 0 (the model can only be yellow or red, and the tooltip says "no dedicated graphics
card found").

## Where the numbers come from

| Server | Size | Shape for the cache |
| --- | --- | --- |
| Ollama | `size` per entry of `GET /api/tags` (file size in bytes) | not in `/api/tags`; `/api/show` per model has it, not asked (up to 200 requests per probe) |
| LM Studio | `size_bytes` per entry of `GET /api/v1/models` (REST docs, https://lmstudio.ai/docs/developer/rest/list, read 2026-12-07; also `architecture`, `quantization`, `params_string`, `max_context_length`) | no layer or head counts in the list |
| Llama (llama.app) | `meta.size` of the OpenAI list entry when present [UNVERIFIED against llama.app; llama.cpp's server writes it] | none |
| Strata | `meta.size` as above [UNVERIFIED against Strata] | none |

A size of 0, a negative, fractional or non-numeric value counts as no size. The light stays grey.

## Reading the hardware

Read once on the first probe and kept (`hardware::detect`, `OnceLock`): the memory does not change
while Hangar runs. Physical memory is `system_usage::total_memory()`.

| Platform | VRAM | Verified |
| --- | --- | --- |
| Windows | DXGI `IDXGIFactory1::EnumAdapters1` and `DXGI_ADAPTER_DESC1.DedicatedVideoMemory`, software adapters skipped, the largest counts; `windows` 0.62 feature `Win32_Graphics_Dxgi` (no new crate) | compiled and run on Windows 11 (2026-12-07): an RTX 4070 read 12 593 397 760 bytes (12010 MiB), `nvidia-smi` says 12282 MiB, so DXGI is slightly lower than the card's nominal memory; other GPUs not measured |
| Linux | largest of amdgpu `device/mem_info_vram_total` (bytes) and `nvidia-smi --query-gpu=memory.total` (MiB); none found: 0; NVIDIA's driver loaded (`/proc/driver/nvidia`) but no figure from `/usr/bin/nvidia-smi`: unknown, never 0 | parsers tested on fixtures; [UNVERIFIED] on real hardware, compiled for Linux only in CI |
| macOS arm64 | shared memory: GPU share = `sysctl iogpu.wired_limit_mb` MiB when above 0, else 75 percent of `hw.memsize` (an estimate) | [UNVERIFIED]: the sysctl names are from the research report, not run on a Mac; not compiled here |
| macOS x64 | unknown (a discrete GPU may exist and is not read) | n/a |

An integrated GPU reports only its small BIOS share as dedicated memory (DXGI) or none (Linux), so
such a machine reads as "needs main memory". This is the conservative side. Known gap on Linux:
an Intel Arc card (i915 or xe) has no `mem_info_vram_total`, so it reads as no card found.

Figures in the tooltip are binary gigabytes written "GB", as the task manager and graphics cards
state them, in the language's number format. A fit rounds the need and the memory down alike, so
"12.1 GB of 12 GB" never appears; a miss rounds the need up and the memory down, so the two never
read as equal.

## Not decided here

- A per-model `/api/show` for Ollama would give layers and heads for an exact cache; it costs a
  request per model.
- The context length the user really starts with (Ollama's `num_ctx`, LM Studio's loaded
  `context_length`) is not read; a loaded model could show its real figure.
