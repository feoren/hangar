---
title: Installing models from Hugging Face in Ollama, LM Studio and Magnitude
type: synthesis
tags: [models, local-llm, ollama, lm-studio, huggingface, gguf, install]
sources: ["[[0022-models-and-local-llm-servers]]", "[[local-model-fit]]", "[[magnitude-download-measurement]]"]
created: 2026-12-07
updated: 2026-12-22
---

# Installing models from Hugging Face in Ollama, LM Studio and Magnitude

"Add model …" ends the Ollama and LM Studio sections of the model menu ("New session" > program
> models) while that server runs on this computer. It opens a dialog: a search field, a list of
the most downloaded GGUF repos (no curated catalog), and per repo its variants with the traffic
light of [[local-model-fit]]. One click asks the program to download the variant; Hangar never
downloads or writes a model file itself and never touches the program's model folder.

Code: `src-tauri/src/hf_hub.rs` (checks, parsers, variants, client with cache),
`src-tauri/src/model_install.rs` (parsers of the two programs' answers, the installation state,
progress bookkeeping, runners), `src-tauri/src/model_hub_commands.rs` (thin commands, main window
only), `src/modelHub.ts`, `src/useModelInstalls.ts`, `src/AddModelDialog.tsx` (the frame),
`src/ModelResults.tsx` (the list), `src/modelSearchList.ts` (its rules, pure), `src/ModelCard.tsx`,
`src/ModelDownloads.tsx`, `src/memorySplit.ts` and `src/MemorySplitBar.tsx` (the memory bar),
`src/RemoveModelDialog.tsx`, rows in `src/ModelMenu.tsx`, `src/modelVariants.ts` (quality words,
order of the sizes).

## The dialog (since 2026-12-22)

From the top: which server (a switch when more than one running server takes models), the search
field, quick ways in, the list, a legend of the memory bar's colors, and the installations.

- **Quick ways in** are plain search words (`coder`, `4B`, `thinking`, empty for the most
  downloaded), because the search knows only names. A card's tags come from the name as well.
- **Only what runs well** is on at first and counts what it holds back. A model runs well when a
  size fits the graphics card, or main memory on a computer without one; a model nothing is known
  about is not held back.
- **The list is a table** with fixed columns: model (name in plain words, the full id in the
  tooltip, maker, tags), speed (the light), memory (the bar over its figures), download (size and
  a quality word) and the action, one strong install button for the recommended size. "Other
  sizes" opens the rest in the same columns with a quiet button each, then the technical name,
  downloads and license. A gated repo says why it has no button. Below 760 px of list width a row
  has two lines with fixed places again.
- **Column widths** do not depend on what is loaded: every row is a CSS `subgrid` of the table, and
  the heading row carries, unseen, the longest text each column can get in the language (`ColumnHead` in
  `ModelColumns.tsx`). A cell that spans columns asks for no width of its own (`width: 0;
  min-width: 100%`), otherwise a long sentence would widen them.
- **The memory bar** shows VRAM, RAM and SSD: solid when the server reports it for a loaded model,
  hatched with "about" when it is the estimate of [[local-model-fit]]. The tooltip rounds the same
  way, so one figure never reads as two.
- **Installations** of every server stand at the foot of the dialog, where room for one is always
  kept (more take theirs from the list's lower end, so no row moves), with progress, remaining time and
  "Cancel" where it works. They use the list's columns (`ColumnWidths` in `ModelColumns.tsx`), as
  does the last line with the note and "Close". Whether a model is installed is what Ollama's and Magnitude's own list
  says, so a removed one can be installed again; right after a download the installation counts
  until the list has named the model once. LM Studio's list does not tell the variant, so there
  only the installation is known.
- **Focus:** a button that goes away while it asks ("Load more", "Show", "Try again") hands the
  focus to the list or card and from there to the first new entry. A lost focus would leave the
  dialog deaf to Escape, because `Dialog.tsx` takes it back only when it renders itself.

The quality word comes from the nominal bits in the quantization's name (`quantBits`: the digit
after `Q`, `IQ`, `TQ`; `F32`, `F16`, `BF16`, `FP8`, `MXFP4`, `NVFP4` by name; `UD-` ignored): 8 and
more "best quality", 5 to 7 "very good", 4 "good", below 4 "small, weaker". The steps are
judgment following the common guidance (Q8 near lossless, Q4_K_M the default), not a measurement
of a particular model.

Whether a model runs well is known only from its variants, two Hugging Face calls each. The list
therefore grows from the top, at most three models asked for at a time: a model appears once it
and all before it are known, so nothing shown ever moves. It rests after six and goes on by six
when its end comes into view (`IntersectionObserver`; without one it does not rest) or the focus
reaches the last card. An outage or the rate limit stops the asking until "Try again", which asks
only for what was cut off; a card asked again on its own keeps its place whatever comes of it.
Each call is cached for 5 minutes by the backend.

## What is offered, and what is not

| Case | Behavior | Why |
| --- | --- | --- |
| Ollama and LM Studio on this computer | "Add model …", also with no model installed yet | they download by themselves |
| Llama (llama.app), Strata | nothing | no way to download a model through them |
| A server set to another address (Settings) | nothing, and the backend refuses with `remote` | the model would land on another computer; the light judges this one |
| Gated repo (`gated` is not `false`) | listed with a "Gated" badge and a notice, no install | no documented token path for Ollama; the backend checks again before it starts |
| Variants too big for this PC (red) | held back as a whole model by "Only what runs well" when no size runs well; inside a card behind one line "N more sizes are too big for this PC" and a "Show" link; when all are red, all are listed with a note | a short list that fits first; nothing is taken away from the person |
| Variant in several files, Ollama | not offered; one line "N sizes are made of several files, which Ollama cannot load" (singular and plural) | Ollama's registry refuses sharded tags (see Variants); `hf_variants` and `model_install_start` both leave them out, so the recommendation never lands on one |
| Variant in several files, LM Studio | offered | LM Studio lists them |
| `UD-` variant, LM Studio | sent without the prefix; when the plain name exists too, only the plain one is offered | LM Studio lists Unsloth's variants without `UD-` and answers 404 to the prefixed name; the plain file is the one the plain name stands for for sure |
| Remove | Ollama only, only names starting with `hf.co/` that Ollama lists, after a confirmation (focus on Cancel) | LM Studio has no documented delete |
| Cancel | Ollama only | see the measurement below; LM Studio has no documented cancel, the dialog says the download goes on there |

## Hugging Face (read-only, anonymous)

Everything goes through the backend to exactly `https://huggingface.co` (https only, no redirects,
no token, 15 s limit, answers capped at 2 MiB for the search, 4 MiB for a tree and 1 MiB for a
detail). Answers are cached for 5 minutes (48 entries), because the anonymous limit is 500 calls
per 5 minutes (`RateLimit-Policy: "fixed window";"api";q=500;w=300` and `RateLimit: "api";r=499;t=153`
were sent by the API, measured 2026-12-07). A 429 becomes the friendly "limited for now" text.

| Call | Use | Measured 2026-12-07 |
| --- | --- | --- |
| `GET /api/models?filter=gguf&sort=downloads&direction=-1&limit=20&expand[]=gated&expand[]=downloads&expand[]=tags[&search=..][&cursor=..]` | list and search | each entry has `id`, `gated` (`false` or a string), `downloads`, `tags` (with `license:<id>`); without `expand[]` only a few fields come back; `expand[]=gguf` is left out because it carries the whole chat template of every model |
| `Link: <...&cursor=...>; rel="next"` | next page | Hangar keeps only the cursor value, checks it against `[A-Za-z0-9+/_=-]{1,1024}` and builds the next URL itself; the window never hands a URL over |
| `GET /api/models/<repo>?expand[]=cardData&expand[]=gated&expand[]=tags` | license (`cardData.license`, else the `license:` tag) and gate | |
| `GET /api/models/<repo>/tree/main?recursive=true` | files and sizes | without `recursive=true` the quantizations that sit in sub folders (`UD-Q4_K_M/...`) are invisible; `lfs.size` is used when present; a tree longer than one page would continue in a `Link` header, which Hangar ignores (the list would be incomplete, not wrong) |

Variants: every `.gguf` file, grouped by the last quantization token of its name (`Q4_K_M`,
`IQ4_XS`, `BF16`, `MXFP4`, with Unsloth's `UD-` prefix kept; upper case), shards
`name-00001-of-00003.gguf` summed, a group with a missing shard dropped. Not variants: names
containing `mmproj` (vision projector), starting with `mtp-` (speculative decoding head) or
`imatrix`. One quantization in two folders counts once.

**Sharded variants cannot be pulled by Ollama.** Measured 2026-12-08 on
`GET https://huggingface.co/v2/<repo>/manifests/<quant>` (the endpoint Ollama asks): for
`bartowski/Meta-Llama-3.1-70B-Instruct-GGUF:Q8_0` (two shards in a sub folder) and for
`unsloth/Qwen3-30B-A3B-GGUF:BF16` it answers "This tag is a sharded GGUF. Ollama does not yet
support pulling sharded GGUF via the registry ..." (https://github.com/ollama/ollama/issues/5245);
single-file tags of the same repos answer a manifest with one model layer of the file's size.
LM Studio lists sharded quantizations of the same repos as available. Unsloth's `UD-` tags work
in Ollama with and without the prefix (`UD-Q4_K_XL` and `Q4_K_XL` gave the same layer).

What is offered depends on the program (`Offer` in `hf_hub.rs`): Ollama gets no variant with more
than one file (counted in `multiFile` for the notice); LM Studio gets every variant, with `UD-X`
dropped where a plain `X` exists and the prefix stripped before the request. Rating and the
recommendation run on what is offered only. The client caches parsed results (variants, detail,
page; 5 minutes, 48 entries), not raw answers, so the cache stays small however big a tree is.

Order: smooth, slow, unknown, too big; inside a light the largest first (the best quality for the
size). Recommended: among the best light that exists (never red) the largest variant with at most 6
bits per weight (`Q6_K`), else the smallest; with no hardware known `Q4_K_M` when offered. The
6-bit cap and the preference are judgment, not measurements: beyond Q6 the download roughly
doubles for little gain, and Hugging Face's own docs call `Q4_K_M` the default.

## Ollama

`POST /api/pull` with `{"model":"hf.co/<repo>:<QUANT>","stream":true}`. Hugging Face's docs say the
quantization name is case-insensitive and that `hf.co` and `huggingface.co` both work
(https://huggingface.co/docs/hub/ollama, read 2026-12-07).

Measured on Ollama 0.40.21, Windows 11, with a 26 MB model (`llama2.c-stories15M`, `Q8_0`):

- The stream is JSON lines: `{"status":"pulling manifest"}`, then many `{"status":"pulling
  <id>","digest":"sha256:...","total":N}` lines **without** `completed` until bytes flow, then
  with `completed`; a second small layer (404 bytes) follows; then `verifying sha256 digest`,
  `writing manifest`, `{"status":"success"}`. Progress is the sum over the layers.
- `DELETE /api/delete` with `{"model":"..."}` answered 200; a second one 404 (Hangar counts a model
  that is already gone as removed).
- An unknown repo did not fail with an HTTP status: the stream said 200 and then `{"error":"pull
  model manifest: realm host \"huggingface.co\" does not match original host \"hf.co\""}`; Hangar
  words that as "not found". Errors inside the stream are therefore as important as HTTP errors.
- **Closing the connection ends the pull.** A 291 MB model (`gemma-3-270m-it`, `Q8_0`) was
  started and the client killed after 2 to 3 s, twice: no model appeared, the `-partial` files in
  Ollama's blob folder stopped changing at that moment (watched for 25 to 50 s). Hangar therefore
  offers "Cancel" for Ollama by ending the task that holds the connection. The partial files stay
  on disk, and a later pull continues from them: measured 2026-12-08 on Ollama 0.40.21 with
  `hf.co/unsloth/gemma-3-270m-it-GGUF:Q8_0`, the first pull cut after 4 s at 46.1 MB, the second
  one's first progress line already said 47.3 MB of 291.5 MB (test model deleted afterwards).
- Error texts are classified by words (no space left, unauthorized, not found, dial tcp and
  similar, invalid model name) into disk full, denied, not found, offline, too old; anything else
  is shown as the program's own words, shortened. The wording of those errors on other Ollama
  versions and platforms is [UNVERIFIED].
- The minimum Ollama version for `hf.co/...` is not documented, so there is no version check; the
  "too old" message comes from an error text or an HTTP 400 without words [UNVERIFIED].

## LM Studio (0.4 and up)

From https://lmstudio.ai/docs/developer/rest/download and
https://lmstudio.ai/docs/developer/rest/download-status (read 2026-12-07): `POST
/api/v1/models/download` with `{"model":"https://huggingface.co/<repo>","quantization":"Q4_K_M"}`
(quantization only for Hugging Face links) answers `job_id`, `status` (`downloading`, `paused`,
`completed`, `failed`, `already_downloaded`), `total_size_bytes`, `started_at`; `already_downloaded`
has no `job_id`. `GET /api/v1/models/download/status/<job_id>` answers `status`, `total_size_bytes`,
`downloaded_bytes`, `bytes_per_second`, `estimated_completion`, `started_at`, `completed_at`. Hangar
polls once a second, gives up after five failed asks in a row (an unreadable answer or an unknown status counts as one), ends as "stalled" when the byte count has not moved for 10 minutes (a paused download, or one that never reports a size, would otherwise be watched for ever), reads `job_id` only when it is a
plain word (`[A-Za-z0-9_-]`, it goes into a URL path), and treats `paused` as progress that stands
still.

Measured 2026-12-08 against LM Studio's local server (`lms server start`, Windows 11) with
`mradermacher/llama2.c-stories15M-GGUF`, `Q8_0` (26.7 MB, removed afterwards):

- The start answered `{"job_id":"job_...","status":"downloading","total_size_bytes":26672064,...}`;
  the status answered `downloaded_bytes`, `bytes_per_second` **as a fraction**
  (`2058709.81`), `estimated_completion`, then `"status":"completed"` with `completed_at`.
- Asking again while it ran gave the same `job_id`; asking after it finished gave
  `{"status":"already_downloaded"}` (HTTP 200). The model appeared in `GET /api/v1/models` at once.
- An unknown job id: HTTP 404 `{"error":{"type":"job_not_found",...}}`.
- An unknown quantization: HTTP 404 `{"error":{"type":"model_not_found","message":"Requested
  quantization 'Q9_X' not found. Available quantizations are: ..."}}`, before any download. The
  list names Unsloth's dynamic quants **without** `UD-` (`Q4_K_XL`, `IQ2_XXS`), and
  `"quantization":"UD-IQ2_XXS"` was refused that way. Lower case (`q8_0`) was accepted.
  `"quantization":"IQ2_XXS"` for `unsloth/gemma-3-270m-it-GGUF` (the name Hangar sends) downloaded
  exactly `gemma-3-270m-it-UD-IQ2_XXS.gguf` (180104224 bytes) and listed it as `IQ2_XXS`
  (measured 2026-12-08, removed afterwards).
- An unknown repo or a repo without GGUF: HTTP 424 with `"type":"unknown"` and a long English
  message.

Still [UNVERIFIED]: how a job that fails midway words its error (Hangar shows a generic "did not
work"), and what happens when the server's API token option is on (Hangar sends no token).

## Magnitude

Since 2026-12-22, through its command line tool (`src-tauri/src/magnitude_cli.rs`,
[[0022-models-and-local-llm-servers]], [[magnitude-download-measurement]]). Offered while the
server runs on this computer and the tool lies in one of Magnitude's install places.

| Step | Command | What Hangar makes of it |
| --- | --- | --- |
| Search | `models search` | 10 repositories a page; gated, unsupported and too big ones are left out; an empty field asks for `gguf` |
| Variants | `models show` | only versions that fit: resident is green, streamed or without a graphics card yellow, each with where it will lie ([[local-model-fit]]); cached 5 minutes |
| Download | `models pull`, then `models list` every second | progress, then "finishing" while Magnitude tunes the model; stalled after 10 minutes without a byte, 30 minutes of tuning |
| Cancel | `models cancel`, then `models list` | discards the partial download; offered while downloading only; a download that had ended counts as installed, a refused cancel frees the button |
| Remove | `models rm` | only Magnitude's own downloads, after a confirmation |

The list asks as for the others; Magnitude's first check of a repository can take a minute, the
list says so. Too big may come without a need; the light then stays red without a figure. Versions carry Magnitude's own names
(`Q4_0 · QAD`). Failures midway, a stalled download and macOS or Linux are [UNVERIFIED]: covered
by tests with a stand-in only.

## Groups in the model menu of the agents

Each provider is a group (`role="group"`, named by its heading) with a mark, its name and, at the
right, "Cloud" or "Local · N models"; the count stays whole while the filter narrows the rows.

- **Three looks**, chosen under Settings > Appearance (`modelGroups`: `bar`, `boxes`, `colors`):
  a bar that stays on top while scrolling, a box per group, or a colored edge and name. An unknown
  or missing value means `colors`. The setting lives in the frontend settings and syncs with them.
- **Colors** are the `--group-*` tokens; a test holds each at 4.5:1 or more in every appearance.
  The name always stands beside the color.
- **A server with an address of its own** says "Own address", not "Local": the address may be
  another computer or this one with another port, and the menu does not guess which.
- **"Too big for your PC"** appears only for a model that is not loaded, on a server without an own
  address. Otherwise the row says that it runs in the cloud or that the split is not known.
- The field and the bar are sticky; `scroll-padding-top` keeps a focused row clear of them.

**Low windows:** up to 640 px of height the add dialog gives up the room kept for downloads; the
downloads scroll within themselves and the list keeps at least 60 px, so "Close" stays inside.

## The installation as a state

`InstallState`: `Starting`, `Downloading { done, total }`, `Finishing`, `Done { already }`,
`Failed(error)`; `Done` and `Failed` are final and accept no step. Progress never claims more than
the total. Events (`model-install-progress`) are batched to one per 250 ms, a change of phase and
the end go out at once; speed is measured over 8 s (or taken from LM Studio), the remaining time
follows from it. At most three installations run at once, the same target while it runs is the
same job, and the last 12 are kept so a dialog that opens meanwhile shows them. When one ends,
Hangar probes the servers at once and again 3 s later, so the model is in the menu without waiting
for the 10 s round.

## Security

Repo ids (`owner/name`, 96 characters of `A-Za-z0-9._-` each, no `..`, no leading `-` or `.`),
quantizations (32 characters of `A-Za-z0-9_-`), search text (control characters dropped, 100
characters, URL-encoded by the URL builder), cursors and LM Studio job ids pass allowlists in the
backend, whatever the window sends. The host is a constant. Before an installation the backend asks
again whether the repo is open and has that variant. A removal accepts only a name that starts with
`hf.co/` and that Ollama lists. Every command checks that it is the main window.

## Known gaps

- Only the download size is rated, no key/value cache shape (see [[local-model-fit]]).
- The popular list is by downloads over all GGUF repos, which includes embedding and image models.
- A repo with more than 1000 files may have an incomplete variant list (see above).
- A model installed in LM Studio cannot be removed from Hangar.
- Magnitude: a model that already lies in another
  program's folder ends as "already there" and stays that program's file.
- "Cancel" is not offered for LM Studio: it could only stop Hangar from watching while the download
  goes on, and an option that does not do what it says is not offered. A stalled job ends with its
  own message instead.
- An error body from a program is read for 30 seconds at most and 16 KiB at most.
- The names and sizes of the variants Ollama cannot load are not sent by the backend
  (`hf_variants` counts them in `multiFile` only), so the card cannot list them as rows.
- What runs well needs one variants call per repo, also for those held back; a search that carries
  a rating per repo would make it free.
