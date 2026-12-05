import { describe, expect, it } from "vitest";

import {
  DEFAULT_ROW_LAYOUT,
  findElement,
  hiddenElements,
  hideElement,
  isRowLineCount,
  loadSummary,
  matchingPreset,
  parseRowLayout,
  sameLayout,
  placeElement,
  planRow,
  presetLayout,
  presetsFor,
  ROW_ELEMENTS,
  MAX_ROW_LINES,
  neededLines,
  ROW_LAYOUT_REVISION,
  ROW_LINE_COUNTS,
  ROW_PRESETS,
  rowAttributes,
  setFormByName,
  showElement,
  standardLayout,
  stepElement,
  usedLines,
  withLineCount,
  type RowElement,
  type RowLayout,
} from "./rowLayout";

/** A layout's lines as "a b | c" strings, empty lines as "|". */
function lines(value: RowLayout): string[] {
  return value.lines.map((line) => `${line.left.join(" ")} | ${line.right.join(" ")}`.trim());
}

/** Every placed element, once each. */
function placed(value: RowLayout): RowElement[] {
  return value.lines.flatMap((line) => [...line.left, ...line.right]);
}

describe("the standard row", () => {
  it("is today's four lines with every element in its long-standing form", () => {
    expect(lines(DEFAULT_ROW_LAYOUT)).toEqual([
      "program signs title model | speed tests state",
      "folder | branch",
      "recap load |",
      "runtime context | tokens",
    ]);
    expect(DEFAULT_ROW_LAYOUT.forms).toEqual({
      state: "word",
      program: "icon",
      folder: "text",
      branch: "text",
      load: "text",
      context: "bar",
    });
    expect(DEFAULT_ROW_LAYOUT.frame).toBe("flat");
    expect(DEFAULT_ROW_LAYOUT.density).toBe("normal");
    // Only the cost waits for the user to place it (added in 0.12.0, in no template).
    expect(hiddenElements(DEFAULT_ROW_LAYOUT)).toEqual(["cost"]);
    expect(presetLayout("standard")).toBe(DEFAULT_ROW_LAYOUT);
  });
});

describe("parsing a stored layout", () => {
  it("reads back every preset unchanged", () => {
    for (const preset of ROW_PRESETS) {
      const stored: unknown = JSON.parse(JSON.stringify(presetLayout(preset)));
      expect(parseRowLayout(stored)).toEqual(presetLayout(preset));
    }
  });

  it("gives the standard row for anything that is no layout", () => {
    for (const value of [undefined, null, "standard", 3, [], true]) {
      expect(parseRowLayout(value)).toEqual(DEFAULT_ROW_LAYOUT);
    }
  });

  it("drops unknown elements and shows each element only once, at its first place", () => {
    const value = parseRowLayout({
      lines: [
        { left: ["title", "price", 7, null, "state"], right: ["state", "branch"] },
        { left: ["branch", "folder"], right: "load" },
      ],
      revision: ROW_LAYOUT_REVISION,
    });
    expect(lines(value)).toEqual(["title state | branch", "folder |", "|", "|"]);
    expect(new Set(placed(value)).size).toBe(placed(value).length);
  });

  it("keeps four lines: more are dropped, missing ones are empty", () => {
    const many = Array.from({ length: 9 }, (_, index) => ({
      left: [ROW_ELEMENTS[index] ?? "title"],
      right: [],
    }));
    const value = parseRowLayout({ lines: many, revision: ROW_LAYOUT_REVISION });
    expect(value.lines).toHaveLength(MAX_ROW_LINES);
    expect(placed(value)).toEqual(["title", "state", "program", "signs"]);
    expect(parseRowLayout({ lines: [{ left: ["title"] }] }).lines).toHaveLength(MAX_ROW_LINES);
    expect(parseRowLayout({ lines: "none" }).lines).toHaveLength(MAX_ROW_LINES);
  });

  it("always shows the title", () => {
    const stored = { lines: [{ left: ["state"], right: [] }], revision: ROW_LAYOUT_REVISION };
    expect(lines(parseRowLayout(stored))[0]).toBe("state title |");
    expect(isTitled(parseRowLayout({ lines: [] }))).toBe(true);
    expect(isTitled(parseRowLayout({}))).toBe(true);
  });

  it("falls back to each default for unknown forms, frame and density", () => {
    const value = parseRowLayout({
      lines: [{ left: ["title"], right: [] }],
      forms: { state: "glow", context: "ring", load: 3, program: null },
      frame: "glass",
      density: "compact",
    });
    expect(value.forms).toEqual({ ...DEFAULT_ROW_LAYOUT.forms, context: "ring" });
    expect(value.frame).toBe("flat");
    expect(value.density).toBe("compact");
    expect(parseRowLayout({ lines: [], forms: "pill" }).forms).toEqual(DEFAULT_ROW_LAYOUT.forms);
  });

  it("does not read more than a bounded number of entries per part", () => {
    const value = parseRowLayout({
      lines: [{ left: [...Array<string>(100).fill("nothing"), "state"], right: [] }],
    });
    expect(isPlaced(value, "state")).toBe(false);
  });
});

function isTitled(value: RowLayout): boolean {
  return findElement(value, "title") !== null;
}

function isPlaced(value: RowLayout, element: RowElement): boolean {
  return findElement(value, element) !== null;
}

describe("moving a stored row style to its layout once", () => {
  it("turns each of the fourteen styles into its preset", () => {
    for (const preset of ROW_PRESETS) {
      expect(parseRowLayout(undefined, preset)).toEqual(presetLayout(preset));
    }
  });

  it("prefers a stored layout over the old style", () => {
    const own = placeElement(DEFAULT_ROW_LAYOUT, "tokens", { line: 0, side: "right", index: 0 });
    const stored: unknown = JSON.parse(JSON.stringify(own));
    expect(parseRowLayout(stored, "ring")).toEqual(own);
  });

  it("gives the standard row for an unknown style", () => {
    expect(parseRowLayout(undefined, "fancy")).toEqual(DEFAULT_ROW_LAYOUT);
  });

  it("builds every preset as the old style showed it, as close as elements allow", () => {
    expect(lines(presetLayout("ring"))).toEqual([
      "context program signs title model | speed tests state",
      "folder | branch",
      "recap load | runtime",
      "|",
    ]);
    expect(presetLayout("ring").forms.context).toBe("ring");
    expect(lines(presetLayout("compact"))).toEqual([
      "program signs title model | speed tests state",
      "folder | branch context",
      "|",
      "|",
    ]);
    expect(lines(presetLayout("accordion"))).toEqual([
      "program signs title model | context speed tests state",
      "|",
      "|",
      "|",
    ]);
    expect(lines(presetLayout("counters"))[0]).toBe(
      "program signs state title model | runtime speed tests",
    );
    expect(lines(presetLayout("columns"))[0]).toBe(
      "program signs state title model | context runtime speed tests",
    );
    expect(presetLayout("columns").forms).toMatchObject({ state: "symbol", context: "number" });
    expect(presetLayout("card")).toMatchObject({
      frame: "card",
      forms: { state: "pill", program: "avatar", context: "ring" },
    });
    expect(presetLayout("tags").forms).toMatchObject({
      folder: "tag",
      branch: "tag",
      load: "pills",
    });
    for (const [preset, state] of [
      ["pill", "pill"],
      ["edge", "edge"],
      ["band", "band"],
    ] as const) {
      expect(presetLayout(preset).forms.state).toBe(state);
      expect(presetLayout(preset).lines).toEqual(DEFAULT_ROW_LAYOUT.lines);
    }
    expect(presetLayout("tiles").forms.load).toBe("tiles");
    expect(presetLayout("segments").forms.context).toBe("segments");
    expect(presetLayout("avatar").forms.program).toBe("avatar");
  });

  it("offers the owner's own row first, under the app's name", () => {
    const hangar = presetLayout("hangar");
    expect(ROW_PRESETS[0]).toBe("hangar");
    expect(lines(hangar)).toEqual([
      "title model signs | speed tests state",
      "folder | branch runtime",
      "recap load | tokens",
      "context |",
    ]);
    // Exactly what Hangar 0.8.0 stored for the row the owner built: the output rate joins it.
    const stored = {
      lines: [
        { left: ["title", "signs"], right: ["state"] },
        { left: ["folder"], right: ["branch", "runtime"] },
        { left: ["load"], right: ["tokens"] },
        { left: ["context"], right: [] },
      ],
      forms: {
        state: "pill",
        program: "avatar",
        folder: "text",
        branch: "text",
        load: "pills",
        context: "segments",
      },
      frame: "flat",
      density: "normal",
    };
    expect(sameLayout(parseRowLayout(stored, undefined), hangar)).toBe(true);
    expect(matchingPreset(parseRowLayout(stored, undefined))).toBe("hangar");
  });

  it("gives every preset its own layout, each element at most once and the title always", () => {
    const seen = new Set<string>();
    for (const preset of ROW_PRESETS) {
      const value = presetLayout(preset);
      seen.add(JSON.stringify(value));
      expect(new Set(placed(value)).size).toBe(placed(value).length);
      expect(isTitled(value)).toBe(true);
      expect(value.lines).toHaveLength(MAX_ROW_LINES);
      // A preset of fewer lines in four lines is your own layout: the editor offers it only for its count.
      expect(matchingPreset(value)).toBe(presetsFor(4).includes(preset) ? preset : null);
    }
    expect(seen.size).toBe(ROW_PRESETS.length);
  });
});

describe("moving elements", () => {
  it("puts an element before the one at a place, also within its own part", () => {
    const moved = placeElement(DEFAULT_ROW_LAYOUT, "title", { line: 0, side: "left", index: 0 });
    expect(lines(moved)[0]).toBe("title program signs model | speed tests state");
    // At the part's end: back where it was.
    const back = placeElement(moved, "title", { line: 0, side: "left", index: 3 });
    expect(lines(back)[0]).toBe("program signs title model | speed tests state");
  });

  it("moves an element to another line and part", () => {
    const moved = placeElement(DEFAULT_ROW_LAYOUT, "tokens", { line: 1, side: "left", index: 1 });
    expect(lines(moved)).toEqual([
      "program signs title model | speed tests state",
      "folder tokens | branch",
      "recap load |",
      "runtime context |",
    ]);
  });

  it("places a hidden element, and clamps a place out of range", () => {
    const hidden = hideElement(DEFAULT_ROW_LAYOUT, "load");
    const moved = placeElement(hidden, "load", { line: 9, side: "right", index: 99 });
    expect(lines(moved)[3]).toBe("runtime context | tokens load");
    expect(lines(placeElement(hidden, "load", { line: -2, side: "left", index: -1 }))[0]).toBe(
      "load program signs title model | speed tests state",
    );
  });

  it("hides an element but never the title", () => {
    const hidden = hideElement(DEFAULT_ROW_LAYOUT, "branch");
    expect(lines(hidden)[1]).toBe("folder |");
    expect(hiddenElements(hidden)).toEqual(["branch", "cost"]);
    expect(hideElement(DEFAULT_ROW_LAYOUT, "title")).toBe(DEFAULT_ROW_LAYOUT);
    expect(hideElement(hidden, "branch")).toBe(hidden);
  });

  it("shows a hidden element where the standard row has it, at the end of that part", () => {
    const value = hideElement(hideElement(DEFAULT_ROW_LAYOUT, "signs"), "state");
    expect(lines(showElement(value, "signs"))[0]).toBe("program title model signs | speed tests");
    expect(lines(showElement(value, "state"))[0]).toBe("program title model | speed tests state");
    expect(showElement(DEFAULT_ROW_LAYOUT, "state")).toBe(DEFAULT_ROW_LAYOUT);
  });

  it("steps left and right through the line, across from one part into the other", () => {
    const right = stepElement(DEFAULT_ROW_LAYOUT, "signs", "right");
    expect(lines(right)[0]).toBe("program title signs model | speed tests state");
    const beyond = stepElement(right, "signs", "right");
    expect(lines(beyond)[0]).toBe("program title model signs | speed tests state");
    const across = stepElement(beyond, "signs", "right");
    expect(lines(across)[0]).toBe("program title model | signs speed tests state");
    const further = stepElement(across, "signs", "right");
    expect(lines(further)[0]).toBe("program title model | speed signs tests state");
    const last = stepElement(stepElement(further, "signs", "right"), "signs", "right");
    expect(lines(last)[0]).toBe("program title model | speed tests state signs");
    expect(lines(stepElement(last, "signs", "right"))[0]).toBe(
      "program title model | speed tests state signs",
    );
    expect(lines(stepElement(across, "signs", "left"))[0]).toBe(
      "program title model signs | speed tests state",
    );
    expect(stepElement(DEFAULT_ROW_LAYOUT, "program", "left")).toBe(DEFAULT_ROW_LAYOUT);
  });

  it("steps up and down to the same part, at the same place where there is one", () => {
    const down = stepElement(DEFAULT_ROW_LAYOUT, "state", "down");
    expect(lines(down).slice(0, 2)).toEqual([
      "program signs title model | speed tests",
      "folder | branch state",
    ]);
    const up = stepElement(DEFAULT_ROW_LAYOUT, "context", "up");
    expect(lines(up).slice(2)).toEqual(["recap context load |", "runtime | tokens"]);
    expect(stepElement(DEFAULT_ROW_LAYOUT, "title", "up")).toBe(DEFAULT_ROW_LAYOUT);
    expect(stepElement(DEFAULT_ROW_LAYOUT, "tokens", "down")).toBe(DEFAULT_ROW_LAYOUT);
    expect(stepElement(hideElement(DEFAULT_ROW_LAYOUT, "load"), "load", "up")).toEqual(
      hideElement(DEFAULT_ROW_LAYOUT, "load"),
    );
  });

  it("changes a form by its name and ignores unknown names", () => {
    expect(setFormByName(DEFAULT_ROW_LAYOUT, "context", "ring").forms.context).toBe("ring");
    expect(setFormByName(DEFAULT_ROW_LAYOUT, "branch", "tag").forms).toEqual({
      ...DEFAULT_ROW_LAYOUT.forms,
      branch: "tag",
    });
    expect(setFormByName(DEFAULT_ROW_LAYOUT, "state", "ring").forms.state).toBe("word");
  });

  it("knows the preset a layout equals, and none for one's own", () => {
    expect(matchingPreset(DEFAULT_ROW_LAYOUT)).toBe("standard");
    expect(matchingPreset(stepElement(DEFAULT_ROW_LAYOUT, "signs", "right"))).toBeNull();
  });
});

describe("the plan for drawing", () => {
  it("leaves out empty lines and finds the title", () => {
    const plan = planRow(presetLayout("compact"));
    expect(plan.lines).toHaveLength(2);
    expect(plan.lines[0]).toMatchObject({ title: true, titleLeft: true, beside: null });
    expect(plan.lines[1]).toMatchObject({ title: false, titleLeft: false });
    expect(plan).toMatchObject({ lead: null, trail: null, state: "word", avatar: false });
  });

  it("takes an avatar or ring at the first line's ends beside the first two lines", () => {
    const ring = planRow(presetLayout("ring"));
    expect(ring.lead).toBe("ring");
    expect(ring.lines[0]?.left).toEqual(["program", "signs", "title", "model"]);
    expect(ring.lines.map((line) => line.beside)).toEqual([1, 2, null]);
    const card = planRow(presetLayout("card"));
    expect(card).toMatchObject({ lead: "avatar", trail: "ring", avatar: true, state: "pill" });
    expect(card.lines[0]?.right).toEqual(["speed", "tests", "state"]);
    // A ring in the middle of a line stays where it is.
    const middle = planRow(setFormByName(DEFAULT_ROW_LAYOUT, "context", "ring"));
    expect(middle.lead).toBeNull();
    expect(middle.lines[3]?.left).toEqual(["runtime", "context"]);
  });

  it("asks the peek for what the row leaves out", () => {
    expect(planRow(DEFAULT_ROW_LAYOUT)).toMatchObject({ peekLoad: false, peekContext: false });
    expect(planRow(presetLayout("compact"))).toMatchObject({ peekLoad: true, peekContext: true });
    expect(planRow(hideElement(DEFAULT_ROW_LAYOUT, "context"))).toMatchObject({
      peekLoad: false,
      peekContext: true,
    });
  });

  it("names the row-wide looks as attributes", () => {
    expect(rowAttributes(planRow(DEFAULT_ROW_LAYOUT))).toEqual({
      "data-row-state": "word",
      "data-row-frame": "flat",
      "data-row-density": "normal",
    });
    expect(rowAttributes(planRow(presetLayout("card")))["data-row-frame"]).toBe("card");
    expect(rowAttributes(planRow(hideElement(DEFAULT_ROW_LAYOUT, "state")))).toMatchObject({
      "data-row-state": "none",
    });
  });
});

describe("load for the peek", () => {
  const names = { cpu: "CPU", memory: "RAM", gpu: "GPU" };

  it("names each value that is there", () => {
    expect(
      loadSummary(
        { cpu: "12%", memory: "476 MB", gpu: "30% · 1.2 GB", gpuLoad: "30%", gpuMemory: "1.2 GB" },
        names,
      ),
    ).toBe("CPU 12% · RAM 476 MB · GPU 30% · 1.2 GB");
    expect(
      loadSummary({ cpu: null, memory: "64 MB", gpu: null, gpuLoad: null, gpuMemory: null }, names),
    ).toBe("RAM 64 MB");
  });
});

describe("the cost element", () => {
  it("is offered but shown by no template", () => {
    expect(ROW_ELEMENTS).toContain("cost");
    expect(hiddenElements(DEFAULT_ROW_LAYOUT)).toContain("cost");
    for (const preset of ROW_PRESETS) {
      expect(findElement(presetLayout(preset), "cost"), preset).toBeNull();
    }
  });

  it("comes back at the end of the tokens' part and stays where it was put", () => {
    const shown = showElement(DEFAULT_ROW_LAYOUT, "cost");
    expect(lines(shown)[3]).toBe("runtime context | tokens cost");
    const stored = parseRowLayout(JSON.parse(JSON.stringify(shown)));
    expect(sameLayout(stored, shown)).toBe(true);
    const moved = placeElement(shown, "cost", { line: 0, side: "right", index: 0 });
    expect(lines(moved)[0]).toBe("program signs title model | cost speed tests state");
    expect(isPlacedOnce(moved, "cost")).toBe(true);
    expect(findElement(hideElement(moved, "cost"), "cost")).toBeNull();
  });
});

function isPlacedOnce(value: RowLayout, element: RowElement): boolean {
  return placed(value).filter((entry) => entry === element).length === 1;
}

describe("the output rate element", () => {
  it("shows in the standard row and every template, just before a state at the right", () => {
    expect(findElement(DEFAULT_ROW_LAYOUT, "speed")).toEqual({ line: 0, side: "right", index: 0 });
    for (const preset of ROW_PRESETS) {
      expect(findElement(presetLayout(preset), "speed"), preset).not.toBeNull();
    }
  });

  it("joins a layout stored before it once, and stays hidden once the user hid it", () => {
    const old = { lines: [{ left: ["title"], right: ["state"] }] };
    expect(lines(parseRowLayout(old))[0]).toBe("title model | speed tests state");
    // The state on the left: the rate goes to the right end of the title's line.
    const left = { lines: [{ left: ["state", "title"], right: ["runtime"] }] };
    expect(lines(parseRowLayout(left))[0]).toBe("state title model | runtime speed tests");
    // A ring at the title line's end keeps spanning the first two lines.
    const ring = {
      lines: [{ left: ["title"], right: ["context"] }],
      forms: { context: "ring" },
    };
    const parsed = parseRowLayout(ring);
    expect(lines(parsed)[0]).toBe("title model | speed tests context");
    expect(planRow(parsed).trail).toBe("ring");
    // Stored since: what the user chose stays, a hidden rate included.
    const hidden = hideElement(DEFAULT_ROW_LAYOUT, "speed");
    expect(parseRowLayout(JSON.parse(JSON.stringify(hidden)))).toEqual(hidden);
    expect(hiddenElements(hidden)).toEqual(["cost", "speed"]);
  });

  it("brings the model badge once after the title to a layout of revision 2, then keeps it hidden", () => {
    const two = { lines: [{ left: ["program", "title"], right: ["speed", "state"] }], revision: 2 };
    expect(lines(parseRowLayout(two))[0]).toBe("program title model | speed tests state");
    const hidden = hideElement(DEFAULT_ROW_LAYOUT, "model");
    expect(parseRowLayout(JSON.parse(JSON.stringify(hidden)))).toEqual(hidden);
    expect(hiddenElements(hidden)).toEqual(["cost", "model"]);
    expect(lines(showElement(hidden, "model"))[0]).toBe(
      "program signs title model | speed tests state",
    );
  });

  it("joins the owner's own layout once, just before the state pill", () => {
    // What an earlier Hangar stored for the owner's row: no revision yet.
    const stored = {
      lines: [
        { left: ["program", "title", "signs"], right: ["state"] },
        { left: ["folder"], right: ["runtime", "branch"] },
        { left: ["load"], right: [] },
        { left: ["context"], right: ["tokens", "cost"] },
      ],
      forms: { state: "pill", folder: "text", branch: "text", load: "pills", context: "bar" },
    };
    const migrated = parseRowLayout(stored);
    expect(lines(migrated)).toEqual([
      "program title model signs | speed tests state",
      "folder | runtime branch",
      "recap load |",
      "context | tokens cost",
    ]);
    expect(migrated.forms).toMatchObject(stored.forms);
    expect(migrated.revision).toBe(ROW_LAYOUT_REVISION);
    // Saved again and read back: the migration does not run a second time.
    const moved = placeElement(migrated, "speed", { line: 3, side: "right", index: 0 });
    const again = parseRowLayout(JSON.parse(JSON.stringify(moved)));
    expect(lines(again)[0]).toBe("program title model signs | tests state");
    expect(lines(again)[3]).toBe("context | speed tokens cost");
  });

  it("comes back before the state when shown again", () => {
    const hidden = hideElement(DEFAULT_ROW_LAYOUT, "speed");
    expect(lines(showElement(hidden, "speed"))[0]).toBe(
      "program signs title model | tests speed state",
    );
    expect(lines(hidden)[0]).toBe("program signs title model | tests state");
  });
});

describe("the test light and the recap", () => {
  it("puts the test light just before the state in the standard row and every template", () => {
    expect(findElement(DEFAULT_ROW_LAYOUT, "tests")).toEqual({ line: 0, side: "right", index: 1 });
    for (const preset of ROW_PRESETS) {
      expect(findElement(presetLayout(preset), "tests"), preset).not.toBeNull();
    }
  });

  it("puts the recap at the start of the load's line in every template that has one", () => {
    expect(findElement(DEFAULT_ROW_LAYOUT, "recap")).toEqual({ line: 2, side: "left", index: 0 });
    for (const preset of ROW_PRESETS) {
      const value = presetLayout(preset);
      const load = findElement(value, "load");
      const recap = findElement(value, "recap");
      if (load === null) expect(recap, preset).toBeNull();
      else expect(recap, preset).toEqual({ line: load.line, side: "left", index: 0 });
    }
    expect(findElement(presetLayout("compact"), "recap")).toBeNull();
    expect(lines(presetLayout("hangar"))[2]).toBe("recap load | tokens");
  });

  it("joins a layout of revision 3 at the load's line once, and stays hidden once hidden", () => {
    const three = {
      lines: [
        { left: ["title"], right: ["speed", "state"] },
        { left: ["folder"], right: [] },
        { left: [], right: ["load"] },
      ],
      revision: 3,
    };
    expect(lines(parseRowLayout(three))[2]).toBe("recap | load");
    const noLoad = { lines: [{ left: ["title"], right: ["state"] }], revision: 3 };
    expect(isPlaced(parseRowLayout(noLoad), "recap")).toBe(false);
    const hidden = hideElement(DEFAULT_ROW_LAYOUT, "recap");
    expect(parseRowLayout(JSON.parse(JSON.stringify(hidden)))).toEqual(hidden);
    expect(hiddenElements(hidden)).toEqual(["cost", "recap"]);
    expect(lines(showElement(hidden, "recap"))[2]).toBe("recap load |");
  });

  it("joins a layout of revision 3 once, and stays hidden once the user hid it", () => {
    const three = {
      lines: [{ left: ["program", "title", "model"], right: ["speed", "state"] }],
      revision: 3,
    };
    expect(lines(parseRowLayout(three))[0]).toBe("program title model | speed tests state");
    const hidden = hideElement(DEFAULT_ROW_LAYOUT, "tests");
    expect(parseRowLayout(JSON.parse(JSON.stringify(hidden)))).toEqual(hidden);
    expect(hiddenElements(hidden)).toEqual(["cost", "tests"]);
    expect(lines(showElement(hidden, "tests"))[0]).toBe(
      "program signs title model | speed tests state",
    );
  });

  it("shows the recap without a load on the first empty line, else at the end of the last", () => {
    expect(lines(showElement(presetLayout("compact"), "recap"))[2]).toBe("recap |");
    const full = hideElement(
      placeElement(DEFAULT_ROW_LAYOUT, "load", { line: 3, side: "left", index: 0 }),
      "recap",
    );
    const noLoad = hideElement(full, "load");
    const filled = placeElement(noLoad, "folder", { line: 2, side: "left", index: 0 });
    expect(lines(showElement(filled, "recap"))[3]).toBe("runtime context recap | tokens");
    const shown = showElement(filled, "recap");
    expect(sameLayout(parseRowLayout(JSON.parse(JSON.stringify(shown))), shown)).toBe(true);
  });
});

describe("a layout for each line count", () => {
  it("keeps title, state, context and folder with branch in every standard row", () => {
    expect(standardLayout(4)).toBe(DEFAULT_ROW_LAYOUT);
    expect(lines(standardLayout(3))).toEqual([
      "program signs title model | speed tests state",
      "folder | branch",
      "runtime context | tokens",
    ]);
    expect(lines(standardLayout(2))).toEqual([
      "program signs title model | speed tests state",
      "folder | branch context",
    ]);
    expect(standardLayout(2).forms.context).toBe("mini");
    expect(lines(standardLayout(1))).toEqual([
      "program signs title model | context speed tests state",
    ]);
    expect(standardLayout(1).density).toBe("compact");
    for (const count of ROW_LINE_COUNTS) {
      const value = standardLayout(count);
      expect(value.lines).toHaveLength(count);
      expect(usedLines(value)).toBe(count);
      for (const element of ["title", "state", "context"] as const) {
        expect(isPlaced(value, element), `${element} in ${String(count)}`).toBe(true);
      }
      if (count > 1) {
        expect(isPlaced(value, "folder")).toBe(true);
        expect(isPlaced(value, "branch")).toBe(true);
      }
    }
  });

  it("brings a layout to a line count without changing what the row draws where it fits", () => {
    const gapped = placeElement(
      hideElement(hideElement(DEFAULT_ROW_LAYOUT, "load"), "recap"),
      "tokens",
      { line: 1, side: "right", index: 1 },
    );
    expect(lines(gapped)).toEqual([
      "program signs title model | speed tests state",
      "folder | branch tokens",
      "|",
      "runtime context |",
    ]);
    const three = withLineCount(gapped, 3);
    expect(lines(three)).toEqual(lines(gapped).filter((line) => line !== "|"));
    expect(planRow(three).lines).toEqual(planRow(gapped).lines);
    // Lines that do not fit join the last line, so nothing is lost.
    expect(lines(withLineCount(DEFAULT_ROW_LAYOUT, 2))).toEqual([
      "program signs title model | speed tests state",
      "folder recap load runtime context | branch tokens",
    ]);
    // Missing lines come empty, and a layout that already fits stays the very same object.
    expect(lines(withLineCount(standardLayout(1), 3))).toEqual([
      "program signs title model | context speed tests state",
      "|",
      "|",
    ]);
    expect(withLineCount(DEFAULT_ROW_LAYOUT, 4)).toBe(DEFAULT_ROW_LAYOUT);
  });

  it("counts the lines a layout needs, at least one", () => {
    expect(neededLines(DEFAULT_ROW_LAYOUT)).toBe(4);
    expect(neededLines(presetLayout("ring"))).toBe(3);
    expect(neededLines(presetLayout("compact"))).toBe(2);
    expect(neededLines(presetLayout("accordion"))).toBe(1);
    expect(isRowLineCount(3)).toBe(true);
    expect(isRowLineCount(0)).toBe(false);
    expect(isRowLineCount("2")).toBe(false);
  });

  it("offers for each count the standard row first and only the presets of exactly its lines", () => {
    // A preset of fewer lines is not offered: under "4 lines" the sidebar would show one line.
    expect(presetsFor(4)).toEqual([
      "hangar",
      "standard",
      "pill",
      "avatar",
      "tags",
      "tiles",
      "edge",
      "band",
      "segments",
      "counters",
    ]);
    expect(presetsFor(3)).toEqual(["standard", "ring", "card"]);
    // "Compact" is the standard row of two lines and not offered twice; "One line" differs from
    // the standard row of one line only by the spacing, which the editor sets anyway.
    expect(presetsFor(2)).toEqual(["standard", "columns"]);
    expect(presetsFor(1)).toEqual(["standard"]);
    for (const preset of ROW_PRESETS) {
      const count = neededLines(presetLayout(preset));
      expect(
        presetsFor(count).includes(preset) || preset === "compact" || preset === "accordion",
      ).toBe(true);
    }
    for (const count of ROW_LINE_COUNTS) {
      expect(presetLayout("standard", count)).toBe(standardLayout(count));
      for (const preset of presetsFor(count)) {
        const value = presetLayout(preset, count);
        expect(value.lines, `${preset} in ${String(count)}`).toHaveLength(count);
        expect(matchingPreset(value)).toBe(preset);
      }
    }
    expect(matchingPreset(hideElement(standardLayout(2), "branch"))).toBeNull();
  });

  it("reads a stored layout for its count, a broken one as that count's standard row", () => {
    const two = presetLayout("columns", 2);
    expect(parseRowLayout(JSON.parse(JSON.stringify(two)), undefined, 2)).toEqual(two);
    expect(parseRowLayout("none", "ring", 2)).toBe(standardLayout(2));
    expect(parseRowLayout(undefined, undefined, 1)).toBe(standardLayout(1));
    // Four stored lines read for one line all join it.
    const stored: unknown = JSON.parse(JSON.stringify(DEFAULT_ROW_LAYOUT));
    expect(lines(parseRowLayout(stored, undefined, 1))).toEqual([
      "program signs title model folder recap load runtime context | speed tests state branch tokens",
    ]);
  });

  it("moves elements only within the layout's own lines", () => {
    const two = standardLayout(2);
    expect(stepElement(two, "folder", "down")).toBe(two);
    expect(lines(stepElement(two, "state", "down"))[1]).toBe("folder | branch context state");
    const clamped = placeElement(two, "load", { line: 3, side: "left", index: 0 });
    expect(lines(clamped)).toEqual([
      "program signs title model | speed tests state",
      "load folder | branch context",
    ]);
    const one = standardLayout(1);
    expect(stepElement(one, "title", "down")).toBe(one);
    expect(lines(showElement(one, "recap"))).toEqual([
      "program signs title model recap | context speed tests state",
    ]);
  });

  it("brings an element back at the end of its part when its home line is beyond the layout", () => {
    // The standard row keeps the folder on line 2 and the load and cost on lines 3 and 4: in a
    // shorter layout they come back at the end of the last line's part, never before the title.
    expect(lines(showElement(standardLayout(1), "folder"))).toEqual([
      "program signs title model folder | context speed tests state",
    ]);
    expect(lines(showElement(standardLayout(2), "load"))).toEqual([
      "program signs title model | speed tests state",
      "folder load | branch context",
    ]);
    expect(lines(showElement(standardLayout(3), "cost"))).toEqual([
      "program signs title model | speed tests state",
      "folder | branch",
      "runtime context | tokens cost",
    ]);
  });
});
