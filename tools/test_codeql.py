"""Tests for tools/codeql.sh (its argument check) and tools/codeql_report.py.

Run: py -3 -I -m unittest discover tools
"""
import contextlib
import io
import json
import os
import subprocess
import unittest
from pathlib import Path

import codeql_report
from test_ci_linux import find_bash
from test_release import test_folder

TOOLS = Path(__file__).resolve().parent


def result(rule, path, line):
    return {
        "ruleId": rule,
        "message": {"text": "Found\n here"},
        "locations": [
            {"physicalLocation": {"artifactLocation": {"uri": path}, "region": {"startLine": line}}}
        ],
    }


class ReportTest(unittest.TestCase):
    def setUp(self):
        self.folder = test_folder(self, "codeql ")
        self.known = self.folder / "known.txt"
        self.known.write_text("# judged\n\nr/one\ta.rs\t2\n", encoding="utf-8")

    def report(self, *results):
        sarif = self.folder / "a.sarif"
        sarif.write_text(json.dumps({"runs": [{"results": list(results)}]}), encoding="utf-8")
        return self.run_main(self.known, sarif)

    def run_main(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = codeql_report.main([str(arg) for arg in args])
        return code, out.getvalue()

    def test_known_findings_pass_wherever_they_stand(self):
        code, out = self.report(result("r/one", "a.rs", 7), result("r/one", "a.rs", 900))
        self.assertEqual(code, 0, out)

    def test_another_rule_another_file_and_one_more_are_new(self):
        for extra in (("r/two", "a.rs"), ("r/one", "b.rs")):
            with self.subTest(extra=extra):
                code, out = self.report(result("r/one", "a.rs", 7), result(*extra, 3))
                self.assertEqual(code, 1)
                self.assertIn(f"{extra[1]}:3: {extra[0]}: Found here", out)
                self.assertNotIn("a.rs:7", out)
        code, out = self.report(*(result("r/one", "a.rs", line) for line in (1, 2, 3)))
        self.assertEqual(code, 1)
        self.assertEqual(out.count("a.rs:"), 3)

    def test_what_cannot_be_read_never_passes(self):
        broken = self.folder / "broken.sarif"
        broken.write_text("{}", encoding="utf-8")
        self.assertEqual(self.run_main(self.known, broken)[0], 2)
        self.assertEqual(self.run_main(self.known, self.folder / "missing.sarif")[0], 2)
        self.assertEqual(self.run_main(self.known)[0], 2)
        self.known.write_text("r/one a.rs 2\n", encoding="utf-8")
        self.assertEqual(self.report()[0], 2)

    def test_the_projects_known_list_is_well_formed(self):
        known = codeql_report.read_known((TOOLS / "codeql-known.txt").read_text(encoding="utf-8"))
        for _, path in known:
            self.assertTrue((TOOLS.parent / path).is_file(), path)


@unittest.skipIf(find_bash() is None, "bash is not available")
class ScriptTest(unittest.TestCase):
    def test_only_the_projects_languages_are_scanned(self):
        for languages, code in (([], 0), (["rust", "actions"], 0), (["rust", "--x"], 2)):
            with self.subTest(languages=languages):
                ran = subprocess.run(
                    [find_bash(), str(TOOLS / "codeql.sh"), *languages],
                    env=dict(os.environ, HANGAR_CODEQL_CHECK_ONLY="1"),
                    capture_output=True,
                    text=True,
                    stdin=subprocess.DEVNULL,
                    check=False,
                )
                self.assertEqual(ran.returncode, code, ran.stderr)


if __name__ == "__main__":
    unittest.main()
