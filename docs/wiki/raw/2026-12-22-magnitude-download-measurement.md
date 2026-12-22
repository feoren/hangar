# Magnitude 0.3.48: download, cancel and remove through its command line tool

Measured 2026-12-22 on Windows 11 x64 (RTX 4070) with `magnitude-cli-only-windows-x64-msvc.tar.gz`
(SHA-256 896d26e460d506042171546962cce977152f02997d1b540c4d9533a6d72878db), unpacked into a test
folder with its data folders redirected there. No global installation, no autostart.

## Command line, all with `--json`

- `models search -- <words>` pages with `--more=<cursor>`. The first uncached search with 44
  results took about 60 s, a cached one 0.6 s. An empty query is refused
  (`Search query must not be empty`). `--` ends the options.
- `models show -- <owner/repo>` lists `inspection.versions` with `label` (for example
  `Q4_0 · QAD`), `modelId`, `downloadBytes` and `assessment` (`Fits` with `residency`,
  `DoesNotFit`, `Unsupported`). A repository that does not exist: `model_repository_not_found`.
  Every version of `bartowski/Llama-3.2-1B-Instruct-GGUF`: `Unsupported` (`TiedOutputHead`).
- `models pull -- <modelId>` returns at once with `outcome` `Started` or `AlreadyOnThisComputer`
  (by model id: `Installing` or `AlreadyCurrent`). A bad file in a very large repository took
  70 s to answer.
- `models list` shows the state: downloading (`completedBytes`, `totalBytes`, sometimes
  `bytesPerSecond`), then optimizing (preparing, compiling, tuning), optimization pending,
  installed. About 100 s after the download for a 379 MB model.
- `models cancel -- <modelId>` exits 0; the entry and the partial data are gone, a new pull starts
  at 0. Cancelling an unknown model exits 0 too.
- `models rm -- <modelId>` of an unknown model: `model_not_found`.
- Errors come on stderr as `{"error":{"code","message"}}` with exit code 1. Without a running
  service the code is `no_service_running`; the tool does not start one.

## Ownership

- A model Magnitude downloaded lies in `~/.magnitude/models/hub/models--<owner>--<repo>/snapshots/<commit>/<file>`
  (`HOME`, else `USERPROFILE`).
- `rm` of a downloaded model with a second copy in the LM Studio folder deleted only Magnitude's
  copy; the other one stayed and is listed separately as `local:...`.
- A pull of a model that already lies in another program's folder answers `AlreadyOnThisComputer`
  and the model stays theirs.
- `rm` of a model found in the Hugging Face cache only hides it; the file stays.
- `models list --json` gives each model an `origin`: `_tag` `Added` with `repository` and `commit`
  for a download of Magnitude's own, `Found` for one found elsewhere. A pull of a file another
  program holds stays `Found`. The output names no file path.
- `GET /inference/v1/models` carries `owned_by` (read with 0.3.49 on a second installation, GET
  only: `lm-studio`, `ollama` for found models).
- Beside the desktop app, `Programs\Magnitude CLI\magnitude.exe` is only a launcher (identical to
  `resources\magnitude-launcher.exe`); the tool itself is `Programs\Magnitude\resources\magnitude.exe`.

## Run of Hangar's own code against it

Test `magnitude_cli::tests::real_magnitude` (127.6 s): search `lfm2.5` (10 repositories, then the
next 10), 8 variants of `LiquidAI/LFM2.5-350M-GGUF`, all resident; `Q4_0` (219 MB) started and
cancelled after 4.5 s, nothing in the store; started again through progress and finishing to
success, file in the store; removed, file gone; a second removal: not found.

## Not measured

A failing download, a stalled one, losing the service midway, a cancel that fails or comes too late,
running the tool through the desktop launcher, macOS and Linux.

## Read from the source (commit `0db3298`), not measured

The interface behind the tool is Magnitude's internal `/rpc` (Effect RPC, protocol version 31,
needs the instance header `x-magnitude-acn-id`, breaking changes listed as "rpc-breaks"). `remove`
deletes files only for a model with origin `Added` and only Magnitude's copy; otherwise it hides.
