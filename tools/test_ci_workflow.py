"""The jobs that build bundles for publishing use no cache (.github/workflows/ci.yml).

Cargo checks a crate's checksum only while downloading it, so a tampered cache would be built
into a bundle that release.py then signs.
"""

import re
import unittest
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parent.parent / ".github" / "workflows" / "ci.yml"
BUNDLE_JOBS = ("linux-bundle", "macos-bundle")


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


if __name__ == "__main__":
    unittest.main()
