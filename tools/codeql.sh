#!/usr/bin/env bash
# GitHub's code scanning, run locally before a push (WSL on Windows, or any Linux x64).
#
# The scan on GitHub runs after the push, so its alerts are public before anybody saw them here.
# This runs the same CodeQL release with the same default query suites and lists what it finds.
#
# Usage, from the repository root on Windows:
#   wsl.exe -e bash tools/codeql.sh [rust|javascript|python|actions ...]   (default: all four)
# Exit code 0: nothing new, 1: findings that tools/codeql-known.txt does not list, 2: no scan.
#
# Everything stays in ~/.cache/hangar-codeql (tool 1.4 GB, downloaded once and checked against its
# SHA-256; a copy of the sources; the results). Nothing is sent anywhere.
set -euo pipefail

# Follow GitHub's version (Security > Code scanning > Tools): another one can find other things.
version="2.27.7"
sha256="3305b7323394d5a0e31b1804bdb6869ecb79417d14b8a7d1ae66e5fdc347ff60"
# Reads the TypeScript files; downloaded only where no Node.js is installed.
node_version="24.24.0"
node_sha256="dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937"

source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cache="$HOME/.cache/hangar-codeql"
tool="$cache/$version"

languages=("$@")
if [ "${#languages[@]}" -eq 0 ]; then
  languages=(rust javascript python actions)
fi
for language in "${languages[@]}"; do
  case "$language" in
    rust | javascript | python | actions) ;;
    *)
      echo "Unknown language: $language (rust, javascript, python, actions)" >&2
      exit 2
      ;;
  esac
done
# For the test of the check above: stop before anything is downloaded or copied.
if [ -n "${HANGAR_CODEQL_CHECK_ONLY:-}" ]; then
  exit 0
fi

# The Rust extractor asks cargo for the dependencies.
if ! command -v cargo >/dev/null && [ -x "$HOME/.cargo/bin/cargo" ]; then
  PATH="$HOME/.cargo/bin:$PATH"
fi

# Unpacks the archive at address $1 with the SHA-256 $2 and moves its folder $3 to $4.
download() {
  local part
  mkdir -p "$HOME/.cache" "$(dirname "$4")"
  part="$(mktemp -d "$cache.XXXXXX")" || return 2
  if curl -fsSL -o "$part/archive.tar.gz" "$1" &&
    echo "$2  $part/archive.tar.gz" | sha256sum --check --quiet &&
    tar -xzf "$part/archive.tar.gz" -C "$part" && mv -- "$part/$3" "$4"; then
    rm -rf -- "$part"
  else
    rm -rf -- "$part"
    return 2
  fi
}

if [ ! -x "$tool/codeql/codeql" ]; then
  echo "== Downloading CodeQL $version (660 MB, once)"
  download "https://github.com/github/codeql-action/releases/download/codeql-bundle-v$version/codeql-bundle-linux64.tar.gz" \
    "$sha256" codeql "$tool/codeql" || exit 2
fi

if [[ " ${languages[*]} " == *" javascript "* ]] && ! command -v node >/dev/null; then
  node="$cache/node-$node_version"
  if [ ! -x "$node/bin/node" ]; then
    echo "== Downloading Node.js $node_version (50 MB, once)"
    download "https://nodejs.org/dist/v$node_version/node-v$node_version-linux-x64.tar.gz" \
      "$node_sha256" "node-v$node_version-linux-x64" "$node" || exit 2
  fi
  PATH="$node/bin:$PATH"
fi

# Only what Git holds or would take is scanned on GitHub, so nothing it ignores or excludes
# (.git/info/exclude) is copied. Windows' own Git first: a worktree made there names its
# repository by a path that only it understands.
list_files() {
  local git
  for git in git.exe git; do
    if command -v "$git" >/dev/null && "$git" ls-files -z -co --exclude-standard 2>/dev/null; then
      return 0
    fi
  done
  return 1
}
rm -rf -- "$cache/src"
mkdir -p "$cache/src" "$cache/db" "$cache/results"
cd "$source_dir"
list_files >"$cache/files" && [ -s "$cache/files" ] || {
  echo "Git lists no files in $source_dir" >&2
  exit 2
}
# A deleted file stands in the list until its deletion is committed.
rsync -a --from0 --files-from="$cache/files" --ignore-missing-args ./ "$cache/src/" || exit 2

# Half the processors: the computer stays usable meanwhile.
threads=$((($(nproc) + 1) / 2))

scan() {
  local language="$1"
  local log="$cache/results/$language.log"
  if ! {
    "$tool/codeql/codeql" database create "$cache/db/$language" --overwrite --language="$language" \
      --build-mode=none --source-root="$cache/src" --threads="$threads" &&
      "$tool/codeql/codeql" database analyze "$cache/db/$language" --threads="$threads" \
        --format=sarif-latest --output="$cache/results/$language.sarif" --no-sarif-add-snippets \
        "codeql/$language-queries:codeql-suites/$language-code-scanning.qls"
  } >"$log" 2>&1; then
    echo "The scan of $language failed; the end of $log:" >&2
    tail -n 20 "$log" >&2
    return 2
  fi
}

for language in "${languages[@]}"; do
  echo "== Scanning $language"
  rm -f -- "$cache/results/$language.sarif"
  scan "$language" || exit 2
done

results=()
for language in "${languages[@]}"; do
  results+=("$cache/results/$language.sarif")
done
python3 -I "$source_dir/tools/codeql_report.py" "$source_dir/tools/codeql-known.txt" "${results[@]}"
