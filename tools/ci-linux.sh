#!/usr/bin/env bash
# The Linux part of the CI check job, run locally before a push (WSL on Windows, or any Linux).
#
# A red Linux run costs a second push and another full CI run, and some faults show only there
# (file modes, links, FIFOs, signals). The repository is copied into the Linux file system first:
# on a Windows drive (/mnt/...) permission, link and watcher tests fail for reasons CI never sees.
#
# Usage, from the repository root on Windows after `pnpm build` (the backend embeds dist/):
#   wsl.exe -e bash tools/ci-linux.sh
# The copy lives in ~/hangar-ci (override with HANGAR_CI_DIR); its build folders stay between
# runs, so only the first run compiles everything. rsync --delete empties the target, so the script
# refuses a target that is / or the home folder, and one that is not empty and lacks the marker
# file .hangar-ci-copy this script puts into its own copy folder. Not below another project's folder: Cargo looks
# upwards for a workspace, and a foreign workspace Cargo.toml above the copy breaks every command.
set -euo pipefail

source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
copy_dir="$(realpath -m -- "${HANGAR_CI_DIR:-$HOME/hangar-ci}")"
marker=".hangar-ci-copy"

if [ "$copy_dir" = "/" ] || [ "$copy_dir" = "$(realpath -m -- "$HOME")" ] || [ "$copy_dir" = "$source_dir" ]; then
  echo "Refusing to use $copy_dir as the copy folder (it would be emptied). Set HANGAR_CI_DIR to a folder of its own." >&2
  exit 2
fi
if [ -e "$copy_dir" ] && [ ! -f "$copy_dir/$marker" ] && [ -n "$(ls -A -- "$copy_dir" 2>/dev/null)" ]; then
  echo "Refusing to use $copy_dir: it is not empty and has no $marker file, so it is not a copy of this script." >&2
  exit 2
fi
# For the test of the checks above: stop before anything is built or copied.
if [ -n "${HANGAR_CI_CHECK_ONLY:-}" ]; then
  exit 0
fi

if [ ! -f "$source_dir/dist/index.html" ]; then
  echo "dist/ is missing: run pnpm build first (the backend embeds it)." >&2
  exit 2
fi

# A login shell may not have put rustup's folder on PATH.
if ! command -v cargo >/dev/null && [ -x "$HOME/.cargo/bin/cargo" ]; then
  PATH="$HOME/.cargo/bin:$PATH"
fi

mkdir -p "$copy_dir"
touch "$copy_dir/$marker"
# Build folders and installed packages stay out: the copy keeps its own target/. The Git data
# comes along, because CI checks out a repository and some tests detect it.
rsync -a --delete \
  --exclude 'node_modules/' --exclude 'target/' \
  --exclude '.claude/' --exclude 'tests/.tmp/' --exclude 'private/' --exclude '.env' --exclude '.env.*' --exclude "$marker" \
  "$source_dir/" "$copy_dir/"
cd "$copy_dir"

# The same settings as the CI check job.
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0

echo "== Backend"
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --no-fail-fast

echo "== Team crates"
for crate in hangar-team-protocol hangar-team-crypto; do
  cargo fmt --manifest-path "crates/$crate/Cargo.toml" --check
  cargo clippy --manifest-path "crates/$crate/Cargo.toml" --all-targets --locked -- -D warnings
  cargo test --manifest-path "crates/$crate/Cargo.toml" --locked --no-fail-fast
  python3 "crates/$crate/test_vectors.py"
done

# The Python tool tests are not part of CI: the release tooling they test runs on Windows only.
echo "Linux checks passed."
