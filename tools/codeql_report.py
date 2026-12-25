"""Lists what tools/codeql.sh found, without what was already judged.

Usage: python3 -I tools/codeql_report.py <known list> <sarif file> [...]
Exit code 0: nothing new, 1: new findings, 2: a file could not be read.

Each line of the known list is `rule<TAB>path<TAB>count`; `#` starts a comment. Line numbers move with
every edit, so a file may hold up to `count` findings of a rule; one more shows all of them.
"""
import json
import sys
from collections import defaultdict
from pathlib import Path


def read_known(text):
    """`{(rule, path): count}` of the known list; ValueError names the line that does not fit."""
    known = {}
    for number, line in enumerate(text.splitlines(), start=1):
        if not line.strip() or line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) != 3 or not parts[2].isascii() or not parts[2].isdigit():
            raise ValueError(f"line {number}: expected rule, path and count, separated by tabs")
        known[(parts[0], parts[1])] = int(parts[2])
    return known


def read_findings(sarif):
    """`(rule, path, line, message)` of every result in a SARIF log."""
    findings = []
    for run in sarif["runs"]:
        for result in run.get("results", []):
            place = result["locations"][0]["physicalLocation"]
            findings.append(
                (
                    result["ruleId"],
                    place["artifactLocation"]["uri"],
                    place.get("region", {}).get("startLine", 1),
                    " ".join(result["message"]["text"].split()),
                )
            )
    return findings


def new_findings(findings, known):
    """The findings of every rule and file that has more of them than the known list allows."""
    groups = defaultdict(list)
    for finding in findings:
        groups[finding[:2]].append(finding)
    return sorted(
        finding
        for key, group in groups.items()
        if len(group) > known.get(key, 0)
        for finding in group
    )


def main(args):
    if len(args) < 2:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    try:
        known = read_known(Path(args[0]).read_text(encoding="utf-8"))
        findings = []
        for name in args[1:]:
            findings += read_findings(json.loads(Path(name).read_text(encoding="utf-8")))
    except (OSError, ValueError, KeyError, IndexError, TypeError) as error:
        print(f"Not readable: {error!r}", file=sys.stderr)
        return 2
    new = new_findings(findings, known)
    for rule, path, line, message in new:
        print(f"{path}:{line}: {rule}: {message}")
    print(f"{len(findings)} findings, {len(new)} of them not in the known list")
    return 1 if new else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
