"""Writes THIRD_PARTY_NOTICES.md: every third-party work Hangar ships, with license and notices.

    py -3 tools/third_party_notices.py            # rewrite THIRD_PARTY_NOTICES.md
    py -3 tools/third_party_notices.py --check    # exit 1 when the file is out of date

The file is generated; never edit it by hand. Its parts and where they come from:

- the hand-written sections (color schemes, the libraries of the local dictation that no crate
  lists): tools/notices/handwritten.md, taken as it is. `{{text:<SPDX id>}}` there becomes the
  name of that license's full text under "License texts";
- fonts: the license files next to the fonts under src/assets/fonts, reproduced in full;
- Rust crates: every crate in the program files for Windows, Linux and macOS, from
  src-tauri/Cargo.lock through cargo-about (`cargo about generate --format json`, configured by
  src-tauri/about.toml: no build or dev dependencies, Hangar's own crates left out);
- npm packages: the production dependencies of the frontend bundle, from pnpm-lock.yaml through
  `pnpm licenses list --prod --json`, with the license files of the installed packages.

Each package entry names its license, the copyright lines of its license files (or the authors of
its manifest when they hold none) and its license texts. Equal texts are printed once: the copyright
lines move to the package entries, and texts that are then the same apart from white space share
one entry under "License texts". NOTICE and COPYRIGHT files are reproduced word for word. For
MPL-2.0 packages the entry says where their source code is.

The output depends only on the inputs: sorted, LF line ends, no date. `--check` compares it with
the file, so CI fails when a lock file changes without a new THIRD_PARTY_NOTICES.md.

Needs cargo-about at exactly CARGO_ABOUT_VERSION (another version may pick other license files)
and the installed node_modules:

    cargo install cargo-about --version 0.9.3 --locked --features cli
    pnpm install --frozen-lockfile
"""

from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import shutil
import subprocess
import sys
import textwrap
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "THIRD_PARTY_NOTICES.md"
HANDWRITTEN = ROOT / "tools" / "notices" / "handwritten.md"
FONTS = ROOT / "src" / "assets" / "fonts"
MANIFEST = Path("src-tauri") / "Cargo.toml"

CARGO_ABOUT_VERSION = "0.9.3"

REGENERATE = (
    "Regenerate it with `py -3 tools/third_party_notices.py` (`python3` outside Windows) after "
    "`pnpm install --frozen-lockfile`, with cargo-about %s installed "
    "(`cargo install cargo-about --version %s --locked --features cli`), and commit the result."
    % (CARGO_ABOUT_VERSION, CARGO_ABOUT_VERSION)
)

# npm packages that ship no license file of their own, and the npm package ("npm") or Rust crate
# ("crate") whose license files cover them: each pair comes from one repository with its license
# files at the root.
NPM_LICENSE_FROM = {
    # The xterm.js monorepo publishes its addons without the root LICENSE that @xterm/xterm ships.
    "@xterm/addon-serialize": ("npm", "@xterm/xterm"),
    # Tauri's plugins-workspace publishes each plugin's JavaScript part with only LICENSE.spdx; the
    # Rust crate of the same plugin and version carries the repository's license files.
    "@tauri-apps/plugin-clipboard-manager": ("crate", "tauri-plugin-clipboard-manager"),
    "@tauri-apps/plugin-dialog": ("crate", "tauri-plugin-dialog"),
    "@tauri-apps/plugin-process": ("crate", "tauri-plugin-process"),
    "@tauri-apps/plugin-updater": ("crate", "tauri-plugin-updater"),
}

# Root files of a package that hold license terms, and those that hold notices to reproduce.
LICENSE_FILE = re.compile(r"^(?:licen[cs]e|copying|ofl)(?:[-_.].*)?$", re.IGNORECASE)
NOTICE_FILE = re.compile(r"^(?:notices?|copyright)(?:[-_.].*)?$", re.IGNORECASE)
# Not license texts although the name says so: SPDX documents, code and package metadata.
NOT_A_TEXT = re.compile(r"\.(?:spdx|js|cjs|mjs|ts|json|map|html?)$", re.IGNORECASE)

# Lines that only frame a comment (`/*`, ` *`, `//`, `#`) around a license header in source.
COMMENT_PREFIX = re.compile(r"^(?:/\*+|\*+/?|//+|#+|;+)\s*")
COMMENT_SUFFIX = re.compile(r"\s*\*+/\s*$")
# "(c)" and "©" count only before a year: "(c) You must retain" is a list item of Apache-2.0.
COPYRIGHT_START = re.compile(r"^(?:copyright\b|(?:\(c\)|©)\s*\d)", re.IGNORECASE)
# "Copyright" as part of a sentence or heading, not as a notice.
COPYRIGHT_PROSE = re.compile(
    r"^copyright\s+(?:and\b|notices?\b|holders?\b|owners?\b|statements?\b|law\b|laws\b|"
    r"interest\b|license\b|protection\b|act\b|of\b|in\b|to\b|is\b|for\b)",
    re.IGNORECASE,
)
# Template lines of license texts ("Copyright [yyyy] [name of copyright owner]").
PLACEHOLDER = re.compile(
    r"\[yyyy\]|\{yyyy\}|<year>|\[year\]|\{year\}|\[name of copyright owner\]|"
    r"\{name of copyright owner\}|<copyright holders?>|<owner>|\[fullname\]",
    re.IGNORECASE,
)
# Control characters some license files carry (form feeds between pages); never shown.
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


class NoticesError(Exception):
    """An input is missing or does not fit; the message says what to do."""


@dataclass(frozen=True)
class Text:
    """One license or notice file of a package: the SPDX id it stands for and its content."""

    license: str
    content: str


@dataclass
class Package:
    kind: str  # "rust" or "npm"
    name: str
    version: str
    expression: str
    # The licenses whose texts apply; for "A OR B" the one Hangar follows.
    used: tuple[str, ...]
    texts: tuple[Text, ...]
    notices: tuple[str, ...] = ()
    authors: tuple[str, ...] = ()
    repository: str | None = None
    # Further license files, read only for their copyright lines: the scan may have taken
    # another file of the package (or the generic SPDX text) as the license text.
    copyright_sources: tuple[str, ...] = ()
    # For a package without license files of its own (NPM_LICENSE_FROM): the package whose files
    # stand in, as "the Rust crate <name> <version>" or "the npm package <name> <version>".
    license_from: str | None = None


@dataclass
class Font:
    name: str
    files: tuple[str, ...]
    licenses: tuple[tuple[str, str], ...]  # (file name, content)


@dataclass
class TextEntry:
    labels: set[str] = field(default_factory=set)
    bodies: set[str] = field(default_factory=set)
    ident: str = ""

    @property
    def body(self) -> str:
        return min(self.bodies)


# Text handling


def clean(text: str) -> str:
    """LF line ends, no trailing white space, no control characters, common indent removed, no
    blank lines at either end and never two in a row."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = CONTROL.sub("", text)
    text = textwrap.dedent("\n".join(line.rstrip() for line in text.split("\n")))
    lines: list[str] = []
    for line in text.split("\n"):
        if line == "" and (not lines or lines[-1] == ""):
            continue
        lines.append(line)
    while lines and lines[-1] == "":
        lines.pop()
    return "\n".join(lines)


def copyright_notice(line: str) -> str | None:
    """The copyright notice a line holds, without comment framing, or None."""
    core = COMMENT_SUFFIX.sub("", COMMENT_PREFIX.sub("", line.strip())).strip()
    if not COPYRIGHT_START.match(core) or PLACEHOLDER.search(core):
        return None
    if COPYRIGHT_PROSE.match(core) or core.rstrip(":").lower() == "copyright":
        return None
    return core


def split_copyright(text: str) -> tuple[list[str], str]:
    """The copyright notices of a license text and the text without them."""
    notices: list[str] = []
    rest: list[str] = []
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        notice = copyright_notice(line)
        if notice is None:
            rest.append(line)
        else:
            notices.append(" ".join(notice.split()))
    return notices, clean("\n".join(rest))


def text_key(body: str) -> str:
    """Texts that differ only in white space are one text."""
    return " ".join(body.split())


def spdx_ids(expression: str) -> list[str]:
    return [
        token
        for token in re.split(r"[\s()]+", expression)
        if token and token.upper() not in ("AND", "OR", "WITH")
    ]


def fence(content: str) -> str:
    """A code fence longer than any backtick run in the content."""
    runs = [len(run) for run in re.findall(r"`{3,}", content)]
    return "`" * max([3, *[run + 1 for run in runs]])


def version_key(version: str) -> tuple:
    return tuple((0, int(part), "") if part.isdigit() else (1, 0, part) for part in re.split(r"[.+-]", version))


# Inputs


def rust_packages(about: dict, read: Callable[[Path], str], names: Callable[[Path], list[str]]) -> list[Package]:
    """The crates of cargo-about's JSON, with the texts cargo-about chose for each."""
    texts: dict[tuple[str, str], list[Text]] = {}
    for entry in about["licenses"]:
        for user in entry["used_by"]:
            crate = user["crate"]
            texts.setdefault((crate["name"], crate["version"]), []).append(Text(entry["id"], entry["text"]))
    packages = []
    for crate in about["crates"]:
        package = crate["package"]
        key = (package["name"], package["version"])
        own = texts.get(key, [])
        if not own:
            raise NoticesError("cargo-about lists no license text for %s %s" % key)
        root = Path(package["manifest_path"]).parent
        listed = sorted(names(root))
        notices = tuple(read(root / name) for name in listed if NOTICE_FILE.match(name))
        sources = tuple(
            read(root / name) for name in listed if LICENSE_FILE.match(name) and not NOT_A_TEXT.search(name)
        )
        packages.append(
            Package(
                kind="rust",
                name=package["name"],
                version=package["version"],
                expression=crate["license"],
                used=tuple(sorted({text.license for text in own})),
                texts=tuple(own),
                notices=notices,
                authors=tuple(package.get("authors") or ()),
                repository=package.get("repository"),
                copyright_sources=sources,
            )
        )
    return packages


def license_of_file(file_name: str, expression: str) -> str:
    """The SPDX id a package's license file stands for: the package's only license, or the one
    its name says (LICENSE-MIT, LICENSE-APACHE-2.0), else the whole expression."""
    ids = spdx_ids(expression)
    if len(ids) == 1:
        return ids[0]
    upper = file_name.upper()
    for hint, spdx in (("APACHE", "Apache-2.0"), ("MIT", "MIT"), ("BSD", "BSD-3-Clause"), ("ISC", "ISC")):
        if hint in upper:
            matches = [candidate for candidate in ids if candidate.upper().startswith(spdx.upper()[:3])]
            return matches[0] if matches else spdx
    return expression


def npm_packages(
    listing: dict,
    read: Callable[[Path], str],
    names: Callable[[Path], list[str]],
    crates: Iterable[Package] = (),
) -> list[Package]:
    """The packages of `pnpm licenses list --json`, one per installed version. `crates` are the
    Rust crates, for the packages whose license files come from a crate (NPM_LICENSE_FROM)."""
    crate_by_name: dict[str, Package] = {}
    for crate in crates:
        known = crate_by_name.get(crate.name)
        if known is None or version_key(crate.version) > version_key(known.version):
            crate_by_name[crate.name] = crate
    found: dict[tuple[str, str], tuple[str, str, Path]] = {}
    for group in listing.values():
        for item in group:
            expression = item.get("license") or "UNKNOWN"
            author = item.get("author") or ""
            for version, path in zip(item["versions"], item["paths"]):
                found[(item["name"], version)] = (expression, author, Path(path))

    def files(path: Path, expression: str) -> tuple[list[Text], list[str]]:
        listed = sorted(names(path))
        licenses = [
            Text(license_of_file(name, expression), read(path / name))
            for name in listed
            if LICENSE_FILE.match(name) and not NOT_A_TEXT.search(name)
        ]
        notices = [read(path / name) for name in listed if NOTICE_FILE.match(name) and not NOT_A_TEXT.search(name)]
        return licenses, notices

    packages = []
    for (name, version), (expression, author, path) in found.items():
        texts, notices = files(path, expression)
        sources: tuple[str, ...] = ()
        license_from: str | None = None
        if not texts and name in NPM_LICENSE_FROM:
            kind, donor = NPM_LICENSE_FROM[name]
            if kind == "crate" and donor in crate_by_name:
                texts = list(crate_by_name[donor].texts)
                sources = crate_by_name[donor].copyright_sources
                license_from = "the Rust crate %s %s" % (donor, crate_by_name[donor].version)
            donors = [key for key in found if kind == "npm" and key[0] == donor]
            if donors:
                donor_key = max(donors, key=lambda key: version_key(key[1]))
                donor_expression, _, donor_path = found[donor_key]
                texts, _ = files(donor_path, donor_expression)
                license_from = "the npm package %s %s" % donor_key
        if not texts:
            raise NoticesError(
                "the npm package %s %s ships no license file; add the package whose license file "
                "covers it to NPM_LICENSE_FROM in tools/third_party_notices.py" % (name, version)
            )
        packages.append(
            Package(
                kind="npm",
                name=name,
                version=version,
                expression=expression,
                used=tuple(sorted({text.license for text in texts})),
                texts=tuple(texts),
                notices=tuple(notices),
                authors=(author,) if author else (),
                copyright_sources=sources,
                license_from=license_from if texts else None,
            )
        )
    return packages


def fonts(folder: Path) -> list[Font]:
    """One font per folder under src/assets/fonts with its license files."""
    result = []
    for path in sorted(folder.iterdir()):
        if not path.is_dir():
            continue
        names = sorted(child.name for child in path.iterdir() if child.is_file())
        licenses = tuple(
            (name, (path / name).read_text(encoding="utf-8")) for name in names if LICENSE_FILE.match(name)
        )
        if not licenses:
            raise NoticesError("the font folder %s has no license file" % path.name)
        files = tuple(name for name in names if not LICENSE_FILE.match(name))
        result.append(Font(path.name, files, licenses))
    return result


# Rendering


def package_sort_key(package: Package) -> tuple:
    return (package.name.lower(), package.name, version_key(package.version), package.version)


def source_note(package: Package) -> str | None:
    """Where the source code of an MPL-2.0 package is (MPL-2.0 section 3.2)."""
    if "MPL" not in package.expression:
        return None
    if package.kind == "rust":
        link = "<https://crates.io/crates/%s/%s>" % (package.name, package.version)
    else:
        link = "<https://www.npmjs.com/package/%s/v/%s>" % (package.name, package.version)
    note = "Source code: %s" % link
    if package.repository:
        note += ", repository <%s>" % package.repository
    return note + ". Hangar uses it unchanged."


def resolve_placeholders(text: str, entries: Iterable[TextEntry]) -> str:
    """`{{text:<SPDX id>}}` becomes the name of that license's full text: of the texts labelled
    with the id, the longest (a full license is longer than a short notice that points to it)."""

    def replace(match: re.Match[str]) -> str:
        spdx = match.group(1)
        candidates = [entry for entry in entries if spdx in entry.labels]
        if not candidates:
            raise NoticesError("tools/notices/handwritten.md names {{text:%s}}, but no package has that text" % spdx)
        candidates.sort(key=lambda entry: (-len(entry.body), ident_sort_key(entry.ident)))
        return candidates[0].ident

    return re.sub(r"\{\{text:([^}]+)\}\}", replace, text)


def render(handwritten: str, font_list: list[Font], packages: list[Package]) -> str:
    entries: dict[str, TextEntry] = {}
    notice_entries: dict[str, TextEntry] = {}
    plan: list[tuple[Package, list[str], list[str], list[str]]] = []

    for package in sorted(packages, key=package_sort_key):
        copyrights: list[str] = []
        keys: list[str] = []
        for text in package.texts:
            notices, body = split_copyright(text.content)
            for notice in notices:
                if notice not in copyrights:
                    copyrights.append(notice)
            if not body:
                continue
            key = text_key(body)
            entry = entries.setdefault(key, TextEntry())
            entry.labels.add(text.license)
            entry.bodies.add(body)
            if key not in keys:
                keys.append(key)
        for source in package.copyright_sources:
            for notice in split_copyright(source)[0]:
                if notice not in copyrights:
                    copyrights.append(notice)
        notice_keys: list[str] = []
        for notice in package.notices:
            content = clean(notice)
            if not content:
                continue
            key = text_key(content)
            entry = notice_entries.setdefault(key, TextEntry())
            entry.labels.add("NOTICE")
            entry.bodies.add(content)
            if key not in notice_keys:
                notice_keys.append(key)
        plan.append((package, copyrights, keys, notice_keys))

    assign_idents(entries.values())
    assign_idents(notice_entries.values(), single=lambda _: "Notice")
    handwritten = resolve_placeholders(clean(handwritten), entries.values())

    rust = [item for item in plan if item[0].kind == "rust"]
    npm = [item for item in plan if item[0].kind == "npm"]
    out: list[str] = []
    out += [
        "# Third-party notices",
        "",
        "Hangar contains software, fonts and color palettes by other authors. This file names each",
        "of them with its license, its copyright notices and the full license text.",
        "",
        "This file is generated by `tools/third_party_notices.py` from `tools/notices/handwritten.md`,",
        "the fonts in `src/assets/fonts`, `src-tauri/Cargo.lock` (through cargo-about) and",
        "`pnpm-lock.yaml` (through `pnpm licenses`). Do not edit it by hand.",
        "",
        "Contents:",
        "",
        "- Color schemes",
        "- Local dictation: libraries in the program",
        "- Fonts (%d)" % len(font_list),
        "- Rust crates (%d)" % len(rust),
        "- npm packages (%d)" % len(npm),
        "- Notice files (%d)" % len(notice_entries),
        "- License texts (%d)" % len(entries),
        "",
        handwritten,
        "",
        "## Fonts",
        "",
        "The fonts Hangar ships for its interface and terminals, with their license files as they",
        "are.",
    ]
    for font in font_list:
        out += ["", "### %s" % font.name, ""]
        if font.files:
            out.append("- Files: %s" % ", ".join(font.files))
        for name, _ in font.licenses:
            out.append("- License file: %s" % name)
        for _, content in font.licenses:
            body = clean(content)
            out += ["", fence(body) + "text", body, fence(body)]

    out += [
        "",
        "## Rust crates",
        "",
        "The crates Hangar's program files are built from on Windows, Linux and macOS",
        "(`src-tauri/Cargo.lock`). Crates used only to build or test Hangar are not part of the",
        'program and not listed. For a crate offered under a choice of licenses ("A OR B"), "Used',
        'under" names the one Hangar follows. Copyright lines come from the license files of the',
        "crate; where these hold none, the authors in its manifest are named.",
    ]
    out += package_lines(rust, entries, notice_entries)
    out += [
        "",
        "## npm packages",
        "",
        "The packages the interface is built from (`pnpm-lock.yaml`, production dependencies).",
        "Copyright lines come from the license files of the package; where these hold none, the",
        "author in its manifest is named.",
    ]
    out += package_lines(npm, entries, notice_entries)
    out += [
        "",
        "## Notice files",
        "",
        "NOTICE and COPYRIGHT files of the packages above, reproduced as they are.",
    ]
    for entry in sorted(notice_entries.values(), key=lambda entry: ident_sort_key(entry.ident)):
        body = entry.body
        out += ["", "### %s" % entry.ident, "", fence(body) + "text", body, fence(body)]
    out += [
        "",
        "## License texts",
        "",
        "Each license text once. Their copyright lines are listed with the packages above.",
    ]
    for entry in sorted(entries.values(), key=lambda entry: ident_sort_key(entry.ident)):
        body = entry.body
        out += ["", "### %s" % entry.ident, "", fence(body) + "text", body, fence(body)]
    return "\n".join(out) + "\n"


def ident_sort_key(ident: str) -> tuple:
    label, _, number = ident.partition(" #")
    return (label.lower(), label, int(number) if number.isdigit() else 0)


def assign_idents(entries: Iterable[TextEntry], single: Callable[[TextEntry], str] | None = None) -> None:
    """Names each text after its licenses, numbered within one label in the order of its text."""
    by_label: dict[str, list[TextEntry]] = {}
    for entry in entries:
        label = single(entry) if single else " / ".join(sorted(entry.labels, key=lambda spdx: (spdx.lower(), spdx)))
        by_label.setdefault(label, []).append(entry)
    for label, group in by_label.items():
        group.sort(key=lambda entry: (text_key(entry.body), entry.body))
        for number, entry in enumerate(group, 1):
            entry.ident = label if len(group) == 1 else "%s #%d" % (label, number)


def package_lines(
    plan: list[tuple[Package, list[str], list[str], list[str]]],
    entries: dict[str, TextEntry],
    notice_entries: dict[str, TextEntry],
) -> list[str]:
    out: list[str] = []
    for package, copyrights, keys, notice_keys in plan:
        out += ["", "### %s %s" % (package.name, package.version), "", "- License: %s" % package.expression]
        # A choice ("A OR B") names the license Hangar follows, unless the texts of all of them are
        # included (npm packages ship every license file of the choice).
        if " OR " in package.expression.upper() and set(package.used) != set(spdx_ids(package.expression)):
            out.append("- Used under: %s" % " AND ".join(package.used))
        if copyrights:
            out += ["- Copyright: %s" % line for line in copyrights]
        elif package.authors:
            out.append("- Authors: %s" % "; ".join(package.authors))
        elif package.repository:
            out.append("- Copyright: the authors of <%s> (the package names none)" % package.repository)
        else:
            out.append("- Copyright: not named in the package")
        texts = sorted((entries[key].ident for key in keys), key=ident_sort_key)
        if texts:
            out.append("- License text: %s" % ", ".join(texts))
        if package.license_from:
            out.append(
                "- License file: the package ships none; the license files of %s, from the same "
                "repository, are used" % package.license_from
            )
        notices = sorted((notice_entries[key].ident for key in notice_keys), key=ident_sort_key)
        if notices:
            out.append("- Notice: %s" % ", ".join(notices))
        note = source_note(package)
        if note:
            out.append("- %s" % note)
    return out


# Running the tools


def inside(path: Path, folder: Path) -> bool:
    return path == folder or folder in path.parents


def find_program(name: str, search_path: str, excluded: list[Path]) -> str:
    """`name` from an absolute folder of `search_path` that is neither inside an `excluded`
    folder (the repository) nor the working folder.

    shutil.which(name) alone looks in the working folder first on Windows, and a relative PATH
    entry resolves against it, so a file planted there would run in place of cargo or pnpm. Only
    the filtered folders are handed to shutil.which, which then honors PATHEXT (pnpm is a .cmd);
    a result that resolves into an excluded folder (a link) is refused as well.
    """
    try:
        working = Path.cwd().resolve()
    except OSError:
        working = None
    barred = [folder.resolve() for folder in excluded] + ([working] if working else [])
    kept = []
    for entry in search_path.split(os.pathsep):
        entry = entry.strip().strip('"')
        if not entry or not os.path.isabs(entry):
            continue
        try:
            folder = Path(entry).resolve(strict=True)
        except OSError:
            continue
        if folder == working or any(inside(folder, other) for other in barred if other != working):
            continue
        kept.append(str(folder))
    found = shutil.which(name, path=os.pathsep.join(kept)) if kept else None
    if found is not None:
        real = Path(found).resolve()
        if real.parent == working or any(inside(real, other) for other in barred if other != working):
            found = None
    if found is None:
        raise NoticesError("%s is not on PATH (folders inside the repository and the working folder do not count). %s" % (name, REGENERATE))
    return found


def program(name: str) -> str:
    return find_program(name, os.environ.get("PATH", ""), [ROOT])


def run(argv: list[str], root: Path) -> str:
    result = subprocess.run(argv, cwd=root, capture_output=True, check=False)
    if result.returncode != 0:
        command = " ".join([Path(argv[0]).stem, *argv[1:]])
        error = result.stderr.decode("utf-8", "replace").strip()
        raise NoticesError("`%s` failed (exit %d):\n%s" % (command, result.returncode, error))
    return result.stdout.decode("utf-8")


def cargo_about(root: Path) -> dict:
    cargo = program("cargo")
    version = run([cargo, "about", "--version"], root).strip()
    if version != "cargo-about %s" % CARGO_ABOUT_VERSION:
        raise NoticesError("found %s, but the notices are made with cargo-about %s. %s" % (version, CARGO_ABOUT_VERSION, REGENERATE))
    return json.loads(
        run([cargo, "about", "generate", "--format", "json", "--manifest-path", str(MANIFEST), "--locked", "--fail"], root)
    )


def pnpm_licenses(root: Path) -> dict:
    return json.loads(run([program("pnpm"), "licenses", "list", "--prod", "--json"], root))


def read_text(path: Path) -> str:
    return path.read_bytes().decode("utf-8", "replace")


def list_names(path: Path) -> list[str]:
    return [child.name for child in path.iterdir() if child.is_file()]


def generate(root: Path, about: dict | None = None, listing: dict | None = None) -> str:
    about = cargo_about(root) if about is None else about
    listing = pnpm_licenses(root) if listing is None else listing
    crates = rust_packages(about, read_text, list_names)
    packages = crates + npm_packages(listing, read_text, list_names, crates)
    handwritten = (root / "tools" / "notices" / "handwritten.md").read_text(encoding="utf-8")
    return render(handwritten, fonts(root / "src" / "assets" / "fonts"), packages)


def check(expected: str, path: Path) -> str | None:
    """None when the file holds exactly `expected`, otherwise what differs and what to do."""
    try:
        actual = path.read_bytes().decode("utf-8")
    except FileNotFoundError:
        return "%s is missing. %s" % (path.name, REGENERATE)
    if actual == expected:
        return None
    diff = list(
        difflib.unified_diff(actual.split("\n"), expected.split("\n"), path.name, "generated", n=1, lineterm="")
    )
    shown = "\n".join(diff[:60]) + ("\n..." if len(diff) > 60 else "")
    return "%s does not match the lock files, fonts or tools/notices/handwritten.md. %s\n\n%s" % (
        path.name,
        REGENERATE,
        shown,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--check", action="store_true", help="only compare, exit 1 when the file is out of date")
    parser.add_argument("--cargo-json", type=Path, help="cargo-about's JSON from a file instead of running it")
    parser.add_argument("--pnpm-json", type=Path, help="pnpm's license list from a file instead of running it")
    args = parser.parse_args(argv)
    try:
        about = json.loads(args.cargo_json.read_text(encoding="utf-8")) if args.cargo_json else None
        listing = json.loads(args.pnpm_json.read_text(encoding="utf-8")) if args.pnpm_json else None
        text = generate(ROOT, about, listing)
    except NoticesError as error:
        print("error: %s" % error, file=sys.stderr)
        return 2
    if args.check:
        problem = check(text, OUTPUT)
        if problem:
            print("error: %s" % problem, file=sys.stderr)
            return 1
        print("%s is up to date." % OUTPUT.name)
        return 0
    with open(OUTPUT, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    print("Wrote %s (%d bytes)." % (OUTPUT.name, len(text.encode("utf-8"))))
    return 0


if __name__ == "__main__":
    sys.exit(main())
