import { describe, expect, it } from "vitest";

import { parseSaved, parseSkills } from "./skills";

describe("what the backend adds to the skills answer", () => {
  it("reads a link, the managed note and a damaged groups file", () => {
    const parsed = parseSkills({
      skills: [
        {
          name: "a",
          places: [
            {
              scope: "global",
              folder: null,
              dir: ".claude/skills",
              readers: [],
              link: { folder: null, dir: ".agents/skills" },
            },
            {
              scope: "global",
              folder: null,
              dir: ".agents/skills",
              readers: [],
              link: { nope: 1 },
            },
          ],
          notes: ["managed", "nameMismatch"],
        },
      ],
      groups: { groups: [] },
      groupsDamaged: true,
    });
    expect(parsed?.skills[0]?.places[0]?.link).toEqual({ folder: null, dir: ".agents/skills" });
    expect(parsed?.skills[0]?.places[1]?.link).toBeNull();
    expect(parsed?.skills[0]?.notes).toEqual(["managed", "nameMismatch"]);
    expect(parsed?.groupsDamaged).toBe(true);
  });

  it("reads what a save stored and where a damaged file went", () => {
    expect(
      parseSaved({
        groups: [{ id: "g1", name: "A", skills: [] }],
        backup: "skill-groups.json.broken",
      }),
    ).toEqual({
      groups: [{ id: "g1", name: "A", skills: [] }],
      backup: "skill-groups.json.broken",
    });
    expect(parseSaved({ groups: [] }).backup).toBeNull();
    expect(parseSaved(null)).toEqual({ groups: [], backup: null });
  });
});
