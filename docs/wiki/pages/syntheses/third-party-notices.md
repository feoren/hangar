---
title: Third-party notices (THIRD_PARTY_NOTICES.md)
type: synthesis
tags: [licenses, release, cargo-about, pnpm, bundle, settings]
sources: ["[[third-party-notices-measurement]]"]
created: 2026-12-02
updated: 2026-12-02
---

# Third-party notices

`THIRD_PARTY_NOTICES.md` at the repository root names every third-party work Hangar ships with
its license, copyright lines and license text. It is generated; nobody edits it by hand.

## What goes in

| Part | Source | How |
| --- | --- | --- |
| Color schemes, local dictation (whisper.cpp, ggml) | `tools/notices/handwritten.md` | taken as it is; `{{text:Apache-2.0}}` becomes the name of the full Apache text |
| Fonts | `src/assets/fonts/*/OFL.txt`, `hack/LICENSE.md` | each license file in full |
| Rust crates | `src-tauri/Cargo.lock` through cargo-about 0.9.3, `src-tauri/about.toml` | the four shipped targets, no build or dev dependencies, Hangar's own crates left out |
| npm packages | `pnpm-lock.yaml` through `pnpm licenses list --prod --json` | license, NOTICE and COPYRIGHT files of the installed packages |

Each package entry has its license expression, "Used under" for a choice ("A OR B": cargo-about
takes the first of `accepted`, MIT before Apache-2.0), the copyright lines of all its license files
(else the manifest's authors, else its repository) and the names of its license texts. The texts
are printed once each under "License texts": copyright lines are moved to the packages, and texts
equal apart from white space share one entry. NOTICE, NOTICES and COPYRIGHT files are reproduced
word for word under "Notice files". MPL-2.0 packages name their source on crates.io or npm
(MPL-2.0 section 3.2). The output is sorted, LF, without a date ([[third-party-notices-measurement]]:
the same bytes under Linux).

Special cases, each with its reason in the code:
- ring 0.17.14: `[ring.clarify]` in `about.toml` with the SHA-256 of its three license files; a ring
  update that changes them fails the generation until the clarification is checked again.
- npm packages without a license file borrow one (`NPM_LICENSE_FROM` in the tool):
  `@xterm/addon-serialize` from `@xterm/xterm`, the `@tauri-apps/plugin-*` packages from the Rust
  crate of the same plugin. Their entries say so in a "License file:" line naming the package and
  version the files come from. A new package without a license file fails the generation.

## Renewing it

After any change to `Cargo.lock`, `pnpm-lock.yaml`, the fonts or the hand-written part:

```
cargo install cargo-about --version 0.9.3 --locked --features cli   # once
pnpm install --frozen-lockfile
py -3 tools/third_party_notices.py            # rewrites the file
py -3 tools/third_party_notices.py --check    # what CI runs; exit 1 with a diff when stale
```

The tool refuses another cargo-about version, because another version may pick other license
files. CI's `audit` job installs the same version and runs `--check`. `tools/ci-linux.sh` does not
run it: the output does not depend on the host, and WSL usually has no Linux Node for pnpm.

## Where it ships

- In the app: Settings > Updates > Open-source licenses opens a dialog with the text and a search
  that keeps the parts (one per heading) holding every word typed. The backend embeds the file at
  build time (`include_str!` in `src-tauri/src/notices.rs`, command `third_party_notices`), so the
  text always belongs to the running binary and needs no file access.
- In the installers: `bundle.resources` in `tauri.conf.json` puts the file and the font license
  files (`licenses/fonts/<font>/...`) into the resource folder: next to `hangar.exe` on Windows,
  `usr/lib/<product name>/` in the .deb and AppImage, `Hangar.app/Contents/Resources/` on macOS
  (tauri-utils 2.10.4 `platform::resource_dir`). The CI bundle jobs check the Linux and macOS
  bundles for both files.

> [!question] Unverified
> The NSIS installer's placement of the resources next to `hangar.exe` follows from
> `resource_dir` reading the program's own folder on Windows; no installer with resources has been
> built yet. Check it at the next release build.
