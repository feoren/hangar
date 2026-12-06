"""Tests for the safety checks of tools/ci-linux.sh: it must never empty `/`, the home folder or a
folder that is not its own copy.

Run: py -3 -I -m unittest discover tools
"""
import os
import shutil
import subprocess
import unittest
from pathlib import Path

from test_release import test_folder

SCRIPT = Path(__file__).resolve().parent / "ci-linux.sh"


def find_bash():
    """A bash that understands the script's paths; the WSL launcher in System32 does not share
    the Windows paths, so it is not used."""
    found = shutil.which("bash")
    if found is None or "system32" in found.lower().replace("\\", "/"):
        return None
    return found


def posix(path):
    """The path as the (Git) bash on Windows spells it: E:/a/b becomes /e/a/b."""
    text = Path(path).as_posix()
    if len(text) > 2 and text[1] == ":":
        return "/" + text[0].lower() + text[2:]
    return text


@unittest.skipIf(find_bash() is None, "bash is not available")
class CiLinuxGuardTest(unittest.TestCase):
    def setUp(self):
        self.home = test_folder(self, "ci-linux home ")

    def run_script(self, target):
        env = dict(os.environ, HOME=posix(self.home), HANGAR_CI_CHECK_ONLY="1")
        env["HANGAR_CI_DIR"] = target
        return subprocess.run(
            [find_bash(), str(SCRIPT)], env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL, check=False
        )

    def test_root_and_the_home_folder_are_refused(self):
        for target in ("/", posix(self.home), posix(self.home) + "/"):
            with self.subTest(target=target):
                result = self.run_script(target)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn("Refusing", result.stderr)

    def test_a_folder_with_foreign_content_is_refused(self):
        folder = self.home / "work"
        folder.mkdir()
        (folder / "notes.txt").write_text("keep", encoding="utf-8")
        result = self.run_script(posix(folder))
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn(".hangar-ci-copy", result.stderr)
        self.assertEqual((folder / "notes.txt").read_text(encoding="utf-8"), "keep")

    def test_new_empty_and_marked_folders_pass(self):
        marked = self.home / "marked"
        marked.mkdir()
        (marked / ".hangar-ci-copy").write_text("", encoding="utf-8")
        (marked / "old.txt").write_text("x", encoding="utf-8")
        empty = self.home / "empty"
        empty.mkdir()
        for target in (self.home / "missing", empty, marked):
            with self.subTest(target=target.name):
                result = self.run_script(posix(target))
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_the_copy_leaves_the_marker_and_the_env_variants_alone(self):
        text = SCRIPT.read_text(encoding="utf-8")
        for expected in ("--exclude '.env.*'", '--exclude "$marker"', 'touch "$copy_dir/$marker"'):
            self.assertIn(expected, text)


if __name__ == "__main__":
    unittest.main()
