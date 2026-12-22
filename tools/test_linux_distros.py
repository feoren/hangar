"""Tests for the parts of tools/linux-distros.sh that need no podman: the names and the usage.

Run: py -3 -I -m unittest discover tools
"""
import subprocess
import unittest
from pathlib import Path

from test_ci_linux import find_bash, posix

TOOLS = Path(__file__).resolve().parent
SCRIPT = TOOLS / "linux-distros.sh"


@unittest.skipIf(find_bash() is None, "bash is not available")
class LinuxDistrosTest(unittest.TestCase):
    def run_script(self, *args):
        return subprocess.run(
            [find_bash(), posix(SCRIPT), *args], capture_output=True, text=True, timeout=60
        )

    def test_lists_every_system_once(self):
        result = self.run_script("--list")
        names = result.stdout.split()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(names), len(set(names)))
        for family in ("ubuntu", "debian", "mint", "pop", "fedora", "leap", "tumbleweed", "arch", "manjaro"):
            self.assertTrue(any(name.startswith(family) for name in names), family)

    def test_a_missing_package_folder_is_a_usage_error(self):
        for args in ([], [posix(TOOLS / "no-such-folder")]):
            result = self.run_script(*args)
            self.assertEqual(result.returncode, 2)
            self.assertIn("Usage", result.stderr)

    def test_every_script_parses(self):
        for script in (SCRIPT, *(TOOLS / "linux-distros" / n for n in ("drive.sh", "inside.sh", "probe"))):
            result = subprocess.run([find_bash(), "-n", posix(script)], capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
