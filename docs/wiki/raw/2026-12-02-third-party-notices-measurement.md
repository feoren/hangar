# Third-party notices: cargo-about and pnpm licenses (measurement)

- Date: 2026-12-02
- Platform: Windows 11 Pro 10.0.26300, x64; WSL 2 on the same machine
- Programs: cargo-about 0.9.3, cargo-deny 0.20.2, pnpm 12.18.0, Python 3 (Windows `py -3`,
  WSL `python3`)
- Purpose: how THIRD_PARTY_NOTICES.md can be generated from `src-tauri/Cargo.lock` and
  `pnpm-lock.yaml`, and whether the result is the same on Windows and Linux.

## Installing cargo-about

`cargo install cargo-about --locked` (0.9.3) compiled the crate and then printed:

```text
warning: none of the package's binaries are available for install using the selected features
  bin "cargo-about" requires the features: `cli`
Consider enabling some of the needed features by passing, e.g., `--features="cli"`
```

`cargo install cargo-about --version 0.9.3 --locked --features cli` installed
`cargo-about.exe` (2 min 26 s). `cargo about generate --help` lists `--format <handlebars|json>`,
`--fail`, `--locked`, `--offline`, `--target`.

## Configuration keys

`about.toml` with `no-clearly-defined = true` failed:

```text
Error: expected a table, found boolean
   ┌─ src-tauri\about.toml:27:22
27 │ no-clearly-defined = true
```

cargo-about 0.9.3 `src/licenses/config.rs` reads only `targets`, `private` (`ignore`,
`registries`), `max-depth`, `ignore-build-dependencies`, `ignore-dev-dependencies`,
`ignore-transitive-dependencies`, `accepted`, `workarounds`, and any other key as a crate table
(`[<crate>.clarify]` with `license`, `files` or `git`, each file with `path`, `checksum`,
`license`, `start`, `end`). Network access (`GitCache`) is used only for `git` clarifications.

## First run

`cargo about generate --format json --manifest-path src-tauri/Cargo.toml --locked --fail` with
the four targets `x86_64-pc-windows-msvc`, `x86_64-unknown-linux-gnu`, `aarch64-apple-darwin`,
`x86_64-apple-darwin`, build and dev dependencies ignored, private crates ignored:

- 496 crates, 250 distinct license texts (MIT 200, ISC 26, Apache-2.0 6, BSD-3-Clause 6,
  MPL-2.0 3, BSL-1.0 2, Unicode-3.0 2, Unlicense 2, CC0-1.0 1, MIT-0 1, Zlib 1).
- Most ISC "texts" were C sources of ring 0.17.14 (the license headers at their top, code
  included).
  ring's `LICENSE` only points to `LICENSE-BoringSSL` (Apache-2.0), `LICENSE-other-bits` (ISC)
  and `third_party/fiat/LICENSE` (Apache-2.0). cargo-about's built-in `ring` workaround carries
  checksums of the ring 0.16 layout.
- With a `[ring.clarify]` over these three files (SHA-256 `005fc765...`, `f025ccfb...`,
  `9eacbcb8...`): 231 distinct texts, ISC 6.
- 52 crates had only a generated SPDX text (`source_path` null), for example `windows` 0.62.2,
  whose `license-mit` is indented by four spaces, and the objc2 crates, which ship no license file.
- No crate in the tree has a NOTICE file at its root; 8 COPYRIGHT or NOTICES files exist
  (gtk-rs crates, rand, unicode crates, cfg_aliases, among others).

## npm

`pnpm licenses list --prod --json`: 72 packages (MIT 65, `MIT OR Apache-2.0` 4,
`Apache-2.0 OR MIT` 1, PSF-2.0 1, BSD-2-Clause 1). Without a license file of their own:
`@xterm/addon-serialize` 0.14.0 and the four `@tauri-apps/plugin-*` packages (only
`LICENSE.spdx`); `@tauri-apps/api` ships `LICENSE-APACHE-2.0`, `LICENSE-MIT` and `LICENSE.spdx`.

## Generated file

`py -3 tools/third_party_notices.py`: 295,990 bytes, 8,152 lines; 9 fonts, 496 crates,
72 npm packages, 8 notice files, 37 license texts after moving copyright lines out of the texts.

## Same output on Linux

The pnpm list made on Windows, with its paths rewritten to `/mnt/e/...`, and cargo-about 0.9.3
run inside WSL on the same checkout:

```text
$ python3 tools/third_party_notices.py --check --pnpm-json tests/.tmp/pnpm-linux.json
THIRD_PARTY_NOTICES.md is up to date.
```

pnpm itself was not run on Linux (WSL has no Linux Node).
