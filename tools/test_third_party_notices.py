"""Tests for third_party_notices.py; files only under tests/.tmp/ in the repository."""

from __future__ import annotations

import json
import os
import random
import re
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import third_party_notices as notices  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
TMP = ROOT / "tests" / ".tmp" / "third-party-notices"

MIT_BODY = """Permission is hereby granted, free of charge, to any person obtaining a copy
of this software, to deal in the Software without restriction.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND."""

APACHE_FULL = """Apache License
Version 2.0, January 2004

TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

(c) You must retain, in the Source form of any Derivative Works that You distribute, all
copyright notices.

END OF TERMS AND CONDITIONS

Copyright [yyyy] [name of copyright owner]"""


def mit(holder: str, indent: str = "") -> str:
    lines = ["MIT License", "", "Copyright (c) %s" % holder, "", *MIT_BODY.split("\n")]
    return "\r\n".join(indent + line if line else line for line in lines) + "\r\n"


class FakeTree:
    """Package folders in memory: read() and names() as the tool gets them from the disk."""

    def __init__(self, files: dict[str, str]) -> None:
        self.files = {Path(path): text for path, text in files.items()}

    def read(self, path: Path) -> str:
        return self.files[path]

    def names(self, folder: Path) -> list[str]:
        return [path.name for path in self.files if path.parent == folder]


def about(*crates: tuple[str, str, str, list[tuple[str, str]]], authors: dict | None = None) -> dict:
    """cargo-about's JSON shape: crates, and one license entry per text with its users."""
    result: dict = {"crates": [], "licenses": []}
    for name, version, expression, texts in crates:
        package = {
            "name": name,
            "version": version,
            "authors": (authors or {}).get(name, []),
            "manifest_path": "/registry/%s-%s/Cargo.toml" % (name, version),
            "repository": "https://example.org/%s" % name,
        }
        result["crates"].append({"package": package, "license": expression})
        for spdx, text in texts:
            result["licenses"].append({"id": spdx, "text": text, "used_by": [{"crate": package}]})
    return result


def pnpm(*packages: tuple[str, str, str, str]) -> dict:
    """`pnpm licenses list --json`: packages grouped by license, versions and paths in pairs."""
    result: dict = {}
    for name, version, expression, path in packages:
        result.setdefault(expression, []).append(
            {"name": name, "versions": [version], "paths": [path], "license": expression, "author": "Someone"}
        )
    return result


class CopyrightTest(unittest.TestCase):
    def test_notices_are_found(self) -> None:
        for line, expected in (
            ("Copyright (c) 2014 Alex", "Copyright (c) 2014 Alex"),
            ("    Copyright 2015-2025 Brian Smith.", "Copyright 2015-2025 Brian Smith."),
            ("/* Copyright (c) 2015, Google Inc. */", "Copyright (c) 2015, Google Inc."),
            ("// Copyright 2016 The Rust Project", "Copyright 2016 The Rust Project"),
            (" * Copyright © 1991-2023 Unicode, Inc.", "Copyright © 1991-2023 Unicode, Inc."),
            ("(c) 2019 Someone", "(c) 2019 Someone"),
            ("© 2023 Adobe", "© 2023 Adobe"),
            ("Copyright (c) Microsoft Corporation. All rights reserved.", "Copyright (c) Microsoft Corporation. All rights reserved."),
        ):
            with self.subTest(line=line):
                self.assertEqual(notices.copyright_notice(line), expected)

    def test_prose_and_templates_are_no_notices(self) -> None:
        for line in (
            "COPYRIGHT AND PERMISSION NOTICE",
            "copyright notice and this permission notice appear in all copies.",
            "Copyright [yyyy] [name of copyright owner]",
            "Copyright (c) <year> <copyright holders>",
            "Copyright (c) <year> <owner>.",
            "(c) You must retain, in the Source form of any Derivative Works",
            "copyright holders be liable",
            "Copyright",
            "Permission is hereby granted",
        ):
            with self.subTest(line=line):
                self.assertIsNone(notices.copyright_notice(line))

    def test_split_moves_the_notices_and_keeps_the_terms(self) -> None:
        found, body = notices.split_copyright(mit("2014 Alex\r\nCopyright (c) 2016 Bea"))
        self.assertEqual(found, ["Copyright (c) 2014 Alex", "Copyright (c) 2016 Bea"])
        self.assertEqual(body, "MIT License\n\n" + MIT_BODY)

    def test_clean_normalizes_white_space_and_control_characters(self) -> None:
        self.assertEqual(notices.clean("\n\n    a  \r\n\r\n\r\n    b\x0c\n\n"), "a\n\nb")


class RenderTest(unittest.TestCase):
    def packages(self) -> list[notices.Package]:
        tree = FakeTree(
            {
                "/registry/zeta-1.0.0/LICENSE-MIT": mit("2020 Zeta"),
                "/registry/zeta-1.0.0/NOTICE": "Zeta includes work by Eta.\r\n",
                "/registry/alpha-0.10.0/COPYRIGHT": "Copyrights are retained by the contributors.",
                "/node/pkg/LICENSE": mit("2019 Pkg People", indent="  "),
                "/node/pkg/LICENSE.spdx": "SPDXVersion: SPDX-2.1",
                "/node/addon/package.json": "{}",
            }
        )
        crates = notices.rust_packages(
            about(
                ("zeta", "1.0.0", "MIT OR Apache-2.0", [("MIT", mit("2020 Zeta"))]),
                ("alpha", "0.10.0", "Apache-2.0", [("Apache-2.0", APACHE_FULL)]),
                ("alpha", "0.9.0", "Apache-2.0", [("Apache-2.0", "Licensed under the Apache License, Version 2.0")]),
                ("css", "0.37.0", "MPL-2.0", [("MPL-2.0", "Mozilla Public License Version 2.0")]),
                authors={"alpha": ["Alpha Author <a@example.org>"]},
            ),
            tree.read,
            tree.names,
        )
        saved = dict(notices.NPM_LICENSE_FROM)
        notices.NPM_LICENSE_FROM["addon"] = ("npm", "pkg")
        self.addCleanup(lambda: (notices.NPM_LICENSE_FROM.clear(), notices.NPM_LICENSE_FROM.update(saved)))
        npm = notices.npm_packages(
            pnpm(("pkg", "2.0.0", "MIT", "/node/pkg"), ("addon", "0.1.0", "MIT", "/node/addon")),
            tree.read,
            tree.names,
            crates,
        )
        return crates + npm

    def render(self, packages: list[notices.Package]) -> str:
        font = notices.Font("mono", ("mono.woff2",), (("OFL.txt", "Copyright 2020 Mono\r\n\r\nSIL OPEN FONT LICENSE"),))
        handwritten = "## Color schemes\n\nSee {{text:Apache-2.0}}.\n"
        return notices.render(handwritten, [font], packages)

    def test_output_is_deterministic(self) -> None:
        packages = self.packages()
        first = self.render(packages)
        for seed in range(5):
            shuffled = list(packages)
            random.Random(seed).shuffle(shuffled)
            self.assertEqual(self.render(shuffled), first)
        self.assertNotIn("\r", first)
        self.assertTrue(first.endswith("\n") and not first.endswith("\n\n"))
        self.assertIsNone(re.search(r"\b20\d\d-\d\d-\d\d\b", first), "no date in the output")
        self.assertNotRegex(first, r"[\u2013\u2014]")

    def test_equal_texts_are_printed_once_with_the_copyrights_at_the_packages(self) -> None:
        text = self.render(self.packages())
        self.assertEqual(text.count("Permission is hereby granted"), 1)
        self.assertIn("### zeta 1.0.0\n\n- License: MIT OR Apache-2.0\n- Used under: MIT\n- Copyright: Copyright (c) 2020 Zeta\n- License text: MIT\n- Notice: Notice #2", text)
        self.assertIn("### pkg 2.0.0\n\n- License: MIT\n- Copyright: Copyright (c) 2019 Pkg People\n- License text: MIT\n", text)

    def test_packages_are_sorted_by_name_and_version(self) -> None:
        text = self.render(self.packages())
        order = re.findall(r"^### (alpha|css|zeta|pkg|addon) (\S+)$", text, re.MULTILINE)
        self.assertEqual(
            order,
            [("alpha", "0.9.0"), ("alpha", "0.10.0"), ("css", "0.37.0"), ("zeta", "1.0.0"), ("addon", "0.1.0"), ("pkg", "2.0.0")],
        )

    def test_authors_stand_in_for_missing_copyright_lines(self) -> None:
        text = self.render(self.packages())
        self.assertIn("### alpha 0.10.0\n\n- License: Apache-2.0\n- Authors: Alpha Author <a@example.org>", text)
        self.assertIn("- Copyright: the authors of <https://example.org/css> (the package names none)", text)

    def test_mpl_packages_name_their_source(self) -> None:
        text = self.render(self.packages())
        self.assertIn("- Source code: <https://crates.io/crates/css/0.37.0>, repository <https://example.org/css>", text)
        self.assertNotIn("https://crates.io/crates/zeta", text)

    def test_notice_and_copyright_files_are_reproduced(self) -> None:
        text = self.render(self.packages())
        self.assertIn("Zeta includes work by Eta.", text)
        self.assertIn("Copyrights are retained by the contributors.", text)
        self.assertNotIn("SPDXVersion", text)

    def test_placeholder_names_the_full_text(self) -> None:
        text = self.render(self.packages())
        # Two Apache-2.0 texts: the short pointer of alpha 0.9.0 and the full license.
        self.assertIn("### Apache-2.0 #2\n\n```text\nLicensed under", text)
        self.assertIn("See Apache-2.0 #1.", text)
        self.assertIn("### Apache-2.0 #1\n\n```text\nApache License", text)

    def test_package_without_license_file_borrows_the_named_one(self) -> None:
        text = self.render(self.packages())
        self.assertIn(
            "### addon 0.1.0\n\n- License: MIT\n- Copyright: Copyright (c) 2019 Pkg People\n- License text: MIT\n"
            "- License file: the package ships none; the license files of the npm package pkg 2.0.0, from "
            "the same repository, are used\n",
            text,
        )
        # A package with its own license file says nothing of the kind.
        self.assertNotIn("ships none", text.split("### pkg 2.0.0", 1)[1])

    def test_package_without_license_file_borrows_from_the_named_crate(self) -> None:
        crates = notices.rust_packages(
            about(("plugin", "2.1.0", "MIT OR Apache-2.0", [("MIT", mit("2017 Plugin People"))])),
            FakeTree({}).read,
            FakeTree({}).names,
        )
        saved = dict(notices.NPM_LICENSE_FROM)
        notices.NPM_LICENSE_FROM["@scope/plugin"] = ("crate", "plugin")
        self.addCleanup(lambda: (notices.NPM_LICENSE_FROM.clear(), notices.NPM_LICENSE_FROM.update(saved)))
        tree = FakeTree({"/node/plugin/LICENSE.spdx": "SPDXVersion: SPDX-2.1"})
        npm = notices.npm_packages(
            pnpm(("@scope/plugin", "2.1.0", "MIT OR Apache-2.0", "/node/plugin")), tree.read, tree.names, crates
        )
        text = notices.render("", [], crates + npm)
        self.assertIn(
            "### @scope/plugin 2.1.0\n\n- License: MIT OR Apache-2.0\n- Used under: MIT\n"
            "- Copyright: Copyright (c) 2017 Plugin People\n- License text: MIT\n"
            "- License file: the package ships none; the license files of the Rust crate plugin 2.1.0, from "
            "the same repository, are used\n",
            text,
        )

    def test_package_without_any_license_file_fails(self) -> None:
        tree = FakeTree({"/node/bare/package.json": "{}"})
        with self.assertRaisesRegex(notices.NoticesError, "bare 1.0.0 ships no license file"):
            notices.npm_packages(pnpm(("bare", "1.0.0", "MIT", "/node/bare")), tree.read, tree.names)

    def test_unknown_placeholder_fails(self) -> None:
        with self.assertRaisesRegex(notices.NoticesError, "Zlib"):
            notices.render("{{text:Zlib}}", [], self.packages())

    def test_fence_outgrows_backticks_in_the_text(self) -> None:
        self.assertEqual(notices.fence("plain"), "```")
        self.assertEqual(notices.fence("a ```` b"), "`````")


class CheckTest(unittest.TestCase):
    def setUp(self) -> None:
        shutil.rmtree(TMP, ignore_errors=True)
        TMP.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, TMP, ignore_errors=True)
        self.path = TMP / "THIRD_PARTY_NOTICES.md"

    def test_equal_file_passes(self) -> None:
        self.path.write_bytes(b"# Notices\n")
        self.assertIsNone(notices.check("# Notices\n", self.path))

    def test_stale_file_says_how_to_regenerate(self) -> None:
        self.path.write_bytes(b"# Notices\nold\n")
        problem = notices.check("# Notices\nnew\n", self.path)
        self.assertIsNotNone(problem)
        self.assertIn("py -3 tools/third_party_notices.py", problem)
        self.assertIn("cargo install cargo-about --version %s" % notices.CARGO_ABOUT_VERSION, problem)
        self.assertIn("-old", problem)
        self.assertIn("+new", problem)

    def test_crlf_file_is_stale(self) -> None:
        self.path.write_bytes(b"# Notices\r\n")
        self.assertIsNotNone(notices.check("# Notices\n", self.path))

    def test_missing_file_is_reported(self) -> None:
        self.assertIn("missing", notices.check("x\n", TMP / "absent.md") or "")


class RepositoryTest(unittest.TestCase):
    def test_handwritten_part_and_fonts_are_readable(self) -> None:
        fonts = notices.fonts(notices.FONTS)
        self.assertTrue(fonts)
        for font in fonts:
            self.assertTrue(font.licenses, font.name)
        handwritten = notices.HANDWRITTEN.read_text(encoding="utf-8")
        self.assertIn("{{text:Apache-2.0}}", handwritten)
        self.assertNotRegex(handwritten, r"[\u2013\u2014]")

    def test_installers_carry_the_notices_and_every_font_license(self) -> None:
        config = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
        resources = config["bundle"]["resources"]
        expected = {"../LICENSE": "LICENSE", "../THIRD_PARTY_NOTICES.md": "THIRD_PARTY_NOTICES.md"}
        for font in notices.fonts(notices.FONTS):
            for name, _ in font.licenses:
                expected["../src/assets/fonts/%s/%s" % (font.name, name)] = "licenses/fonts/%s/%s" % (font.name, name)
        self.assertEqual(resources, expected)
        for source in resources:
            self.assertTrue((ROOT / "src-tauri" / source).is_file(), source)

    def test_generated_file_starts_with_the_generated_header(self) -> None:
        text = notices.OUTPUT.read_text(encoding="utf-8")
        self.assertTrue(text.startswith("# Third-party notices\n"))
        self.assertIn("generated by `tools/third_party_notices.py`", text)
        self.assertNotIn("\r", text)


class ProgramSearchTest(unittest.TestCase):
    """program() takes tools only from absolute PATH folders outside the repository and the
    working folder, where a planted file could otherwise run in place of cargo or pnpm."""

    def setUp(self) -> None:
        self.tmp = Path(__file__).resolve().parent.parent / "tests" / ".tmp"
        self.tmp.mkdir(parents=True, exist_ok=True)
        self.base = Path(tempfile.mkdtemp(prefix="notices program ", dir=self.tmp))
        self.addCleanup(shutil.rmtree, self.base, ignore_errors=True)
        self.name = "notices-marker-tool"
        self.good = self.base / "good"
        self.bad = self.base / "repo"
        self.work = self.base / "work"
        for folder in (self.good, self.bad, self.work):
            folder.mkdir()
        self.file = self.name + (".exe" if os.name == "nt" else "")

    def plant(self, folder: Path) -> Path:
        path = folder / self.file
        path.write_bytes(b"marker")
        path.chmod(0o755)
        return path

    def find(self, entries: list[Path | str]) -> str | None:
        path = os.pathsep.join(str(entry) for entry in entries)
        with mock.patch.object(notices.Path, "cwd", return_value=self.work):
            try:
                return notices.find_program(self.name, path, [self.bad])
            except notices.NoticesError:
                return None

    def test_a_tool_in_a_trusted_folder_is_found(self) -> None:
        planted = self.plant(self.good)
        self.assertEqual(Path(self.find([self.good])), planted)

    def test_the_repository_and_the_working_folder_never_count(self) -> None:
        self.plant(self.bad)
        self.plant(self.work)
        self.assertIsNone(self.find([self.bad, self.work]))
        planted = self.plant(self.good)
        self.assertEqual(Path(self.find([self.work, self.bad, self.good])), planted)

    def test_relative_and_empty_entries_never_count(self) -> None:
        self.plant(self.work)
        self.assertIsNone(self.find(["", ".", "work", os.curdir]))

    def test_a_relative_entry_never_counts_even_when_it_names_a_trusted_folder(self) -> None:
        # A relative entry resolves against the real working folder; "good" from base is a folder
        # that would pass as an absolute entry.
        self.plant(self.good)
        previous = Path.cwd()
        os.chdir(self.base)
        self.addCleanup(os.chdir, previous)
        self.assertIsNone(self.find(["good", os.path.join(".", "good")]))
        self.assertIsNotNone(self.find([self.good]))


if __name__ == "__main__":
    unittest.main()
