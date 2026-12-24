"""The jobs that build bundles for publishing use no cache (.github/workflows/ci.yml).

Cargo checks a crate's checksum only while downloading it, so a tampered cache would be built
into a bundle that release.py then signs.
"""

import re
import unittest
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parent.parent / ".github" / "workflows" / "ci.yml"
BUNDLE_JOBS = ("linux-build", "macos-bundle")


def jobs() -> dict[str, str]:
    """The text of every job by its name."""
    text = WORKFLOW.read_text(encoding="utf-8").replace("\r\n", "\n")
    parts = re.split(r"(?m)^  ([\w-]+):[ ]*\n", text.split("\njobs:\n", 1)[1])
    return dict(zip(parts[1::2], parts[2::2]))


class BundleJobsTest(unittest.TestCase):
    def test_bundles_are_built_without_a_cache(self) -> None:
        for name in BUNDLE_JOBS:
            with self.subTest(job=name):
                steps = [
                    line
                    for line in jobs()[name].split("\n")
                    if not line.lstrip().startswith("#")
                ]
                for line in steps:
                    self.assertNotIn("actions/cache", line)
                    self.assertIsNone(re.match(r"\s*cache:", line), line)

    def test_every_downloaded_tool_of_the_appimage_has_a_checksum(self) -> None:
        job = jobs()["linux-build"]
        self.assertNotIn("/download/continuous/", job)
        downloaded = re.findall(r"curl -fsSL --retry 3 -o (\S+)", job)
        self.assertEqual(len(downloaded), job.count("curl -"))
        pinned = re.findall(r"(?m)^\s*[0-9a-f]{64}  (\S+)$", job)
        self.assertTrue(downloaded)
        self.assertEqual(sorted(downloaded), sorted(pinned))
        self.assertLess(job.index("sha256sum -c"), job.index("pnpm tauri build"))

    def test_the_appimage_is_not_built_where_its_webkit_gets_no_updates(self) -> None:
        # The packages take WebKitGTK from the system and need the oldest glibc instead.
        job = jobs()["linux-build"]
        runners = dict(re.findall(r"- kind: (\w+)\n\s+runner: (\S+)", job))
        self.assertEqual(runners, {"packages": "ubuntu-22.04", "appimage": "ubuntu-24.04"})
        self.assertIn("name: linux-bundles\n", jobs()["linux-bundle"])


if __name__ == "__main__":
    unittest.main()
