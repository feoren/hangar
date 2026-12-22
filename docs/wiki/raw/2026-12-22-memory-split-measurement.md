# Memory split of local model servers: measurement and source reading (2026-12-22)

Machine: Windows 11, NVIDIA RTX 4070 (12282 MiB per nvidia-smi), 64 GB RAM.

## Ollama 0.40.25, measured

An own `ollama serve` with `OLLAMA_HOST=127.0.0.1:11500` and an own, empty model folder. Model
`qwen3:0.6b` (Q4_K_M, 522653767 bytes in `/api/tags`), loaded with `POST /api/generate` and
`options`, then `GET /api/ps`. Afterwards the model was deleted and the process ended.

No option (all on the card; nvidia-smi 7128 MiB in use, 1924 MiB without a model):

```json
{"models":[{"name":"qwen3:0.6b","model":"qwen3:0.6b","size":5395269550,"digest":"7df6b6e09427a769808717c0a93cadc4ae99ed4eb8bf5ca557c90846becea435","details":{"parent_model":"","format":"gguf","family":"qwen3","families":["qwen3"],"parameter_size":"751.63M","quantization_level":"Q4_K_M"},"expires_at":"2026-12-22T17:40:46.5947091+01:00","size_vram":5395269550,"context_length":40960,"runner":"llamacpp"}]}
```

`"num_gpu": 10` (10 of 29 layers; nvidia-smi 4078 MiB):

```json
{"models":[{"name":"qwen3:0.6b","model":"qwen3:0.6b","size":5878872799,"digest":"7df6b6e09427a769808717c0a93cadc4ae99ed4eb8bf5ca557c90846becea435","details":{"parent_model":"","format":"gguf","family":"qwen3","families":["qwen3"],"parameter_size":"751.63M","quantization_level":"Q4_K_M"},"expires_at":"2026-12-22T17:40:52.5651023+01:00","size_vram":2189888060,"context_length":40960,"runner":"llamacpp"}]}
```

`"num_gpu": 0` (nvidia-smi 1924 MiB): `"size":5500211034`, `"size_vram":0`, `"context_length":40960`.

Server log, buffers per load:

```
num_gpu unset  offloaded 29/29 layers to GPU
               CUDA0 model 409.29 MiB, CUDA_Host model 83.46 MiB
               CUDA0 KV 4480.00 MiB, CUDA0 compute 256.04 MiB, CUDA_Host compute 200.07 MiB
num_gpu 10     offloaded 10/29 layers to GPU
               CUDA0 model 215.31 MiB, CUDA_Host model 277.44 MiB
               CPU KV 3040.00 MiB, CUDA0 KV 1440.00 MiB, CUDA0 compute 433.13 MiB
num_gpu 0      CPU KV 4480.00 MiB, CPU compute 272.07 MiB
```

The log also says `disabling mmap for llama-server load by default`.

## LM Studio, documentation only

`GET /api/v1/models` (https://lmstudio.ai/docs/developer/rest/list): `loaded_instances[].config` has
`context_length`, `eval_batch_size`, `parallel`, `flash_attention`, `num_experts`,
`offload_kv_cache_to_gpu`. No layer count, no VRAM or RAM figure. `POST /api/v1/models/load`
(https://lmstudio.ai/docs/developer/rest/load) reports none either. `lms load --gpu`
(https://lmstudio.ai/docs/cli/local-models/load): "If not specified, LM Studio will automatically
determine optimal GPU usage."

## llama.cpp's server, documentation and source

`tools/server/README.md` and `common/fit.cpp` of github.com/ggml-org/llama.cpp, master at
63cce872ae6c8e365c98fd04a39d48d7e88c8366.

- `/props`, `/slots` and `/metrics` name no memory placement.
- Router mode with `--models-memory-margin N` (off by default) adds `memory` to every entry of
  `GET /models`: `"effective"` is what a loaded instance has allocated, null otherwise:

```js
"memory": {
  "status": "measured", // unmeasured | measuring | measured | failed
  "min": {
    "n_ctx": 4096,
    "devices": [
      { "kind": "device", "name": "CUDA0", "total": 25757220864, "free": 24387584000, "model": 4986635264, "context": 536870912, "compute": 301989888 },
      { "kind": "host",   "name": "Host", "model": 263454720, "context": 0, "compute": 16793600 }
    ]
  },
  "max":       { "n_ctx": 131072, "devices": [ /* ... */ ] },
  "effective": { "n_ctx": 131072, "devices": [ /* ... */ ] } // null unless the model is loaded
}
```

- `--gpu-layers` defaults to `auto` and `--fit` to `on`: as much as possible on the devices, a
  margin of 1024 MiB per device (`--fit-target`), the rest in host memory. For a mixture of experts
  the dense layers come first and expert tensors move to the host.

## Strata, source

github.com/Niko1221/Strata at 1e878cc7fd86e780a9fbed45ad598b4c9e01fe00, `docs/DETAILS.md`:

- "Normally all of a model's experts are copied into RAM (23-50 GB, pinned) and the GPU holds a copy
  of the most-used ones." With less RAM: `--mmap-experts` maps them from the file ("With a small GPU
  most experts come from the SSD"), `--resident-experts`, or `--resident-budget-gib N` with "the rest
  read from the files".
- `GET /metrics` has the memory in use of the whole machine (`hardware`), hit rates and
  `file_blobs` per request, no bytes of the model per place. `/props` and `/v1/models` have none.

## Unsloth Studio, source

github.com/unslothai/unsloth at dcdffb052c29d7268b7ada8e3e761ba32f438170, `studio/backend`:

- `GET /v1/models` has no size and no placement.
- `GET /api/inference/status` has `resident_mib` and `resident_on_gpu` for the one active model:
  the buffers on the GPU, or the process memory of a CPU-only build. The part of a shared model that
  lies in RAM is not reported.
- GGUF models run in llama-server with `--fit on`.

## Magnitude, source and earlier recordings

github.com/magnitudedev/magnitude at 0db32981877ffe1b3c43e1a54e061568d1c84f7f and the output of
0.3.48 recorded for `2026-12-22-magnitude-download-measurement.md`.

- `models list --json` and `models show --json` keep `placement` and `residency` of an assessment;
  of `memory` they print `totalRequiredBytes`, `requiredSystemMemoryBytes` and `breakdown`, not the
  memory domains.
- The ids of `models list --json` and of `/inference/v1/models` both come from the inventory's
  model id.
- A loaded model has `acquisitionState.residencyState`:
  `{"_tag":"Ready","allocation":{"contextWindowTokens","memoryDomains":[{"modelBytes",
  "contextBytes","computeBytes","auxiliaryBytes"}],"streaming"?:{"diskBytes",...}},"device"}`. The
  tool drops the ids of the domains. Order: `store_ledgers` in
  `inference/engine/executor/src/domain/state.rs` ("Each store's ledger, the device's first"), then
  the host's; the service and the tool keep it. An integrated GPU's store is folded into the
  system's. Read from the source; no loaded model was recorded.
- 406 recorded assessments: the device's required bytes (total less system) are never below
  `placement.deviceBytes` and include context and buffers; the total is weights plus context plus
  overhead; for a streamed model it covers only the least held in system memory.

A streamed model on this machine (served context 131072):

```json
{"_tag":"Fits","memory":{"totalRequiredBytes":13373951985,"requiredSystemMemoryBytes":2059391621,"breakdown":{"weightsBytes":10910125184,"contextBytes":1238238560,"overheadBytes":1225588241}},"residency":{"_tag":"Streamed"},"placement":{"deviceBytes":9728137728,"hostBytes":16003104768,"diskBytes":0,"lookupDiskBytes":0}}
```

A larger one, with experts and table rows on the disk: `deviceBytes` 5245760000, `hostBytes`
41943014400, `diskBytes` 8349312000, `lookupDiskBytes` 28866739200.
