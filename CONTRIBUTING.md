# Contributing to Hangar

Thanks for your interest. Bug reports, ideas and pull requests are welcome.
Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before you start

- For larger changes, open an issue first so we can agree on the approach.
- The rules below apply to every change; design decisions are recorded in [`docs/wiki`](docs/wiki/index.md).
  Please write issues and pull requests in English.

## Development

```sh
pnpm install
pnpm tauri dev
```

Besides Rust, Node.js and pnpm, the backend needs what the local dictation's speech engine
(whisper.cpp, built from source) needs: **CMake**, a **C++ compiler** and **libclang** for bindgen.

- Windows: Visual Studio Build Tools (C++ workload, which includes CMake) and LLVM
  (`winget install LLVM.LLVM`). Put CMake on `PATH` and set `LIBCLANG_PATH` to LLVM's `bin` folder.
- macOS: the Xcode Command Line Tools and `brew install cmake`.
- Linux: `cmake`, `clang`, `libclang-dev` and, for the microphone, `libasound2-dev`, next to the
  [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

`.cargo/config.toml` fixes the CPU baseline of that build (x86-64 with AVX2, no `-march=native`).

The whole check suite must pass before a pull request is merged:

```sh
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
cargo fmt --manifest-path crates/hangar-team-protocol/Cargo.toml --check
cargo clippy --manifest-path crates/hangar-team-protocol/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path crates/hangar-team-protocol/Cargo.toml
cargo fmt --manifest-path crates/hangar-team-crypto/Cargo.toml --check
cargo clippy --manifest-path crates/hangar-team-crypto/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path crates/hangar-team-crypto/Cargo.toml
python3 crates/hangar-team-protocol/test_vectors.py  # Windows: py -3
python3 crates/hangar-team-crypto/test_vectors.py
pnpm format:check && pnpm lint && pnpm test && pnpm build
```

GitHub scans every push with CodeQL. To see its findings before pushing, run the same scan locally on
Linux or in WSL (first run downloads 660 MB; `rust`, `javascript`, `python` or `actions` as an argument
scans one language). `tools/codeql-known.txt` lists what was judged and is no problem:

```sh
bash tools/codeql.sh          # Windows: wsl.exe -e bash tools/codeql.sh
```

`THIRD_PARTY_NOTICES.md` is generated from `src-tauri/Cargo.lock`, `pnpm-lock.yaml`, the fonts and
`tools/notices/handwritten.md`. After changing any of them, regenerate it (needs
`cargo install cargo-about --version 0.9.3 --locked --features cli` and installed `node_modules`):

```sh
python3 tools/third_party_notices.py          # Windows: py -3; --check only compares, as CI does
```

`pnpm tauri build` builds an installer. Custom programs are defined under **Settings > Terminals &
agents** (stored in `profiles.toml`; **Help > About Hangar** shows the path), API keys go to the
system keychain.

## Guidelines

- **Commits:** [Conventional Commits](https://www.conventionalcommits.org) in English
  (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`), one logical change per commit.
- **Tests:** new behavior comes with a test. A bug gets a failing test first, then the fix. Tests are
  never weakened to make them pass. Test files go under the git-ignored `tests/.tmp/`, never into the
  system temp folder: `test_support::TempDir` in unit tests, `tests/common` in integration tests,
  `test_folder` in the Python tools. Guard tests fail on new uses of the system temp folder.
- **Rust:** no `unwrap`/`expect` outside tests unless an invariant is documented; `thiserror` in
  modules; `unsafe` only with a `// SAFETY:` comment.
- **TypeScript:** `strict`, no `any`, no unchecked casts.
- **Processes:** always start programs as an argv array, never as a shell string.
- **Shortcuts:** never bind `Ctrl+<letter>` alone; those keys belong to shells and agent CLIs.
  Shortcuts live in `src/shortcuts.ts` and have tests.
- **Dependencies:** add one only with a justification covering maintenance status, license
  (MIT, Apache-2.0 or BSD) and size.
- **UI text:** add every new string to `src/i18n/<language>.ts` for all supported languages; `de.ts`
  is the source, and a missing key is a type error. Other code imports `src/i18n.ts`, never a
  language file; the only exception is `src/i18n/everyLanguage.ts` (texts needed in every language).

## Sign-off (DCO)

Every commit carries a `Signed-off-by` line with your real name and e-mail address. With it you
certify the [Developer Certificate of Origin 1.1](https://developercertificate.org): you wrote the
change, or have the right to submit it under the project's license. `git commit -s` adds the line:

```text
Signed-off-by: Jane Doe <jane@example.com>
```

Forgot it? `git commit --amend -s` fixes the last commit, `git rebase --signoff main` all commits
of a branch.

## License

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
The name "Hangar" and the logo are not covered by that license; see [TRADEMARKS.md](TRADEMARKS.md).
