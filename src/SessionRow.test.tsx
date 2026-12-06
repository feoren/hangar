import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CONTEXT_SEGMENTS } from "./ContextLine";
import { createTranslator, I18nContext } from "./i18n";
import type { ResourceParts } from "./resources";
import {
  DEFAULT_ROW_LAYOUT,
  hideElement,
  parseRowLayout,
  placeElement,
  planRow,
  presetLayout,
  ROW_PRESETS,
  setFormByName,
  showElement,
  standardLayout,
  type RowLayout,
  type RowLineCount,
} from "./rowLayout";
import { RowLayoutField, RowLayoutPreview, RowLayoutSetting } from "./RowLayoutSettings";
import { DEFAULT_ROW_LAYOUTS, setRowLayout, type RowLinesState } from "./rowLines";
import { SessionRowBody, type RowBodyProps } from "./SessionRow";
import { SessionLoad } from "./SessionLoad";
import { EMPTY_RECAP, type SessionRecap } from "./sessionRecap";

const english = createTranslator("en");

function render(element: ReactElement): string {
  return renderToStaticMarkup(
    <I18nContext.Provider value={english}>{element}</I18nContext.Provider>,
  );
}

/** How many elements carry `name` among their classes. */
function count(html: string, name: string): number {
  return [...html.matchAll(/class="([^"]*)"/g)].filter((match) =>
    (match[1] ?? "").split(" ").includes(name),
  ).length;
}

const USAGE: ResourceParts = {
  cpu: "12%",
  memory: "476 MB",
  gpu: null,
  gpuLoad: null,
  gpuMemory: null,
};

const PROGRAM = { kind: "letters", text: "C", color: "#d97757" } as const;

function row(value: RowLayout, extra: Partial<RowBodyProps> = {}): string {
  return render(
    <SessionRowBody
      plan={planRow(value)}
      name="hangar"
      badge={null}
      program={PROGRAM}
      marker={undefined}
      line={{ word: "working", full: "Claude Code is working" }}
      waiting={false}
      chip="working"
      signs={<span className="session-signs">sign</span>}
      place="hangar"
      branch="main"
      team={false}
      usage={USAGE}
      gpuColumn={false}
      runtime="1 hr"
      context={{ used: 215_500, window: 1_000_000 }}
      language="en"
      {...extra}
    />,
  );
}

/** The class lists of the row's lines, top to bottom. */
function lineClasses(html: string): string[] {
  return [...html.matchAll(/class="(row-line[^"]*)"/g)].map((match) => match[1] ?? "");
}

describe("the standard row", () => {
  const html = row(DEFAULT_ROW_LAYOUT);

  it("keeps its four lines: title and state, folder and branch, load, run time and context", () => {
    expect(lineClasses(html)).toEqual([
      "row-line session-title-row",
      "row-line",
      "row-line",
      "row-line",
    ]);
    for (const name of [
      "session-title",
      "session-path",
      "session-branch",
      "session-load",
      "session-runtime",
      "session-context-bar",
      "session-context-tokens",
      "state-dot",
      "session-status",
    ]) {
      expect(count(html, name)).toBe(1);
    }
  });

  it("says its state in words and adds none of the other forms' parts", () => {
    expect(html).toContain('<span class="session-status">working</span>');
    for (const name of [
      "status-chip",
      "session-avatar",
      "session-ring",
      "session-context-mini",
      "session-context-segments",
      "session-shape",
      "session-resource-label",
      "tag",
      "has-lead",
    ]) {
      expect(count(html, name)).toBe(0);
    }
  });

  it("keeps title, state and signs in that order for screen readers, the signs drawn first", () => {
    const title = html.indexOf('class="session-title"');
    const full = html.indexOf("Claude Code is working");
    const state = html.indexOf('class="session-state state-word"');
    const signs = html.indexOf('class="row-before-title"');
    expect(title).toBeGreaterThan(0);
    expect(full).toBeGreaterThan(title);
    expect(state).toBeGreaterThan(full);
    expect(signs).toBeGreaterThan(state);
    expect(html).toContain(
      '<span class="row-before-title"><span class="row-cell" data-cell="signs"><span class="session-signs">sign',
    );
  });

  it("pushes the right part to the edge with one spacer per line that has one", () => {
    expect(count(html, "row-push")).toBe(3);
  });

  it("shows the program's small icon only where the group does not name the program", () => {
    expect(count(html, "badge")).toBe(0);
    expect(count(row(DEFAULT_ROW_LAYOUT, { badge: PROGRAM }), "badge")).toBe(1);
  });

  it("drops a line without anything to show", () => {
    const bare = row(DEFAULT_ROW_LAYOUT, { place: null, branch: null, usage: null });
    expect(lineClasses(bare)).toHaveLength(2);
    const quiet = row(DEFAULT_ROW_LAYOUT, { runtime: null, context: undefined, usage: null });
    expect(count(quiet, "session-runtime")).toBe(0);
  });

  it("says the context's numbers once, also when the row hides the context", () => {
    expect(html.match(/Context 22% full/g)).toHaveLength(1);
    const hidden = row(hideElement(DEFAULT_ROW_LAYOUT, "context"));
    expect(count(hidden, "session-context-bar")).toBe(0);
    expect(hidden).toContain("Context 22% full");
  });
});

describe("the forms", () => {
  it("state: a tinted pill, a solid band pill, a tint without the dot, or the bare symbol", () => {
    const pill = row(presetLayout("pill"));
    expect(pill).toContain('class="session-state state-pill"');
    expect(count(pill, "state-dot")).toBe(1);
    const band = row(presetLayout("band"));
    expect(band).toContain('class="session-state state-band"');
    expect(count(band, "state-dot")).toBe(0);
    expect(count(row(presetLayout("edge")), "state-dot")).toBe(0);
    const symbol = row(setFormByName(DEFAULT_ROW_LAYOUT, "state", "symbol"));
    expect(symbol).toContain('class="status-chip working"');
    expect(count(symbol, "session-status")).toBe(0);
    expect(symbol).toContain("Claude Code is working");
    expect(row(setFormByName(DEFAULT_ROW_LAYOUT, "state", "symbol"), { chip: null })).toContain(
      '<span class="session-shape" aria-hidden="true"><span class="state-dot"></span></span>',
    );
  });

  it("program: an avatar with the state dot on its corner, beside the first two lines", () => {
    const html = row(presetLayout("avatar"));
    expect(html).toMatch(
      /class="row-span row-lead"><span class="session-avatar"[^>]*><span class="badge"[^>]*>C<\/span><span class="state-dot">/,
    );
    expect(html).toContain('class="session-text has-lead"');
    expect(lineClasses(html)).toEqual([
      "row-line session-title-row beside beside-1",
      "row-line beside beside-2",
      "row-line",
      "row-line",
    ]);
    // The corner dot says the state; the word drops its own.
    expect(count(html, "state-dot")).toBe(1);
  });

  it("context: a ring beside the lines, a faint empty one without numbers", () => {
    const html = row(presetLayout("ring"));
    expect(html).toContain('<span class="session-ring-value">22</span>');
    expect(html).toMatch(/class="row-span row-lead"><span class="session-ring/);
    expect(row(presetLayout("ring"), { context: undefined })).toContain(
      'class="session-ring empty"',
    );
  });

  it("card: avatar at the start, ring at the end, the run time on the load line", () => {
    const html = row(presetLayout("card"));
    expect(html).toContain('class="session-text has-lead has-trail"');
    expect(html.indexOf("row-trail")).toBeGreaterThan(html.indexOf("session-branch"));
    expect(html).toMatch(/class="session-load row-fact".*class="row-push".*session-runtime/);
  });

  it("context: ten segments, a small bar or the share alone", () => {
    const segments = row(presetLayout("segments"));
    expect(count(segments, "session-context-segments")).toBe(1);
    expect(count(segments, "session-context-bar")).toBe(0);
    expect(count(segments, "segment-on")).toBe(2);
    const html = render(
      <SessionRowBody
        {...rowProps()}
        plan={planRow(presetLayout("segments"))}
        context={{ used: 215_500, window: 1_000_000 }}
      />,
    );
    expect((html.match(/<span( class="segment-on")?><\/span>/g) ?? []).length).toBe(
      CONTEXT_SEGMENTS,
    );
    const compact = row(presetLayout("compact"));
    expect(lineClasses(compact)).toHaveLength(2);
    expect(compact).toMatch(/class="session-branch row-where".*class="session-context-mini"/);
    expect(compact).toContain('<span class="session-context-share">22%</span>');
    const number = row(presetLayout("columns"));
    expect(number).toContain('class="session-context row-fact"');
    expect(count(number, "session-context-bar")).toBe(0);
  });

  it("load: outlined pills or tiles with names; folder and branch as tags", () => {
    const tags = row(presetLayout("tags"));
    expect(tags).toContain('class="session-load row-fact pills"');
    expect(tags).toContain('class="session-path row-where tag"');
    expect(tags).toContain('class="session-branch row-where tag"');
    const tiles = row(presetLayout("tiles"));
    expect(tiles).toContain('class="session-load row-fact tiles"');
    expect(count(tiles, "session-resource-label")).toBe(2);
  });

  it("counters and columns: the state symbol before the title, the run time at its end", () => {
    for (const preset of ["counters", "columns"] as const) {
      const html = row(presetLayout(preset));
      expect(html).toContain('class="session-shape"');
      expect(html).toMatch(/class="row-push".*class="session-runtime row-fact"/);
      expect(count(html, "session-runtime")).toBe(1);
    }
  });

  it("puts what stands before the title in the title's part only", () => {
    // The title at the right edge: everything keeps its order, nothing moves in front.
    const value = parseRowLayout({ lines: [{ left: ["state"], right: ["signs", "title"] }] });
    const html = row(value);
    expect(count(html, "row-before-title")).toBe(0);
    expect(html.indexOf("session-state")).toBeLessThan(html.indexOf("session-signs"));
  });
});

function rowProps(): RowBodyProps {
  return {
    plan: planRow(DEFAULT_ROW_LAYOUT),
    name: "hangar",
    badge: null,
    program: PROGRAM,
    marker: undefined,
    line: { word: "working", full: "Claude Code is working" },
    waiting: false,
    chip: "working",
    signs: null,
    place: null,
    branch: null,
    team: false,
    usage: null,
    gpuColumn: false,
    runtime: null,
    context: undefined,
    language: "en",
  };
}

describe("tiles", () => {
  it("name each value", () => {
    const html = render(<SessionLoad usage={USAGE} gpuColumn form="tiles" />);
    expect(html).toContain('<span class="session-resource-label" aria-hidden="true">CPU</span>');
    expect(html).toContain('<span class="session-resource-label" aria-hidden="true">RAM</span>');
    expect(html).toContain('<span class="session-resource-label" aria-hidden="true">GPU</span>');
  });
});

describe("the settings' preview", () => {
  it("draws a group of two rows for every preset, inert and hidden from screen readers", () => {
    for (const preset of ROW_PRESETS) {
      const html = render(<RowLayoutPreview plan={planRow(presetLayout(preset))} language="en" />);
      expect(html).toContain('aria-hidden="true" inert=""');
      expect(count(html, "session")).toBe(2);
      expect(count(html, "agent-group")).toBe(1);
      expect(count(html, "tree-guide")).toBe(2);
    }
  });

  it("carries the row-wide looks as attributes", () => {
    const html = render(<RowLayoutPreview plan={planRow(presetLayout("card"))} language="en" />);
    expect(html).toContain('data-row-frame="card"');
    expect(html).toContain('data-row-state="pill"');
    expect(html).toContain('data-row-density="normal"');
  });
});

/** The layouts with `layout` as the shown one of `count` lines. */
function rows(layout: RowLayout, count: RowLineCount = 4): RowLinesState {
  return setRowLayout({ rowLayouts: DEFAULT_ROW_LAYOUTS, rowLines: count }, count, layout);
}

describe("the builder", () => {
  const html = render(
    <RowLayoutField value={rows(DEFAULT_ROW_LAYOUT)} language="en" onChange={() => undefined} />,
  );

  it("offers the four line counts on top, the shown one chosen", () => {
    expect(html).toContain('aria-labelledby="settings-row-lines"');
    expect(html).toContain('aria-describedby="settings-row-lines-help"');
    for (const name of ["4 lines", "3 lines", "2 lines", "1 line"]) {
      expect(html).toContain(`<span>${name}</span>`);
    }
    expect(html).toContain('<input type="radio" name="row-lines" checked="" value="4"/>');
    expect(html).not.toContain('checked="" value="2"');
  });

  it("edits the layout of the chosen count, with exactly its lines and the presets that fit", () => {
    const two = render(
      <RowLayoutField
        value={rows(standardLayout(2), 2)}
        language="en"
        onChange={() => undefined}
      />,
    );
    expect(two).toContain('<input type="radio" name="row-lines" checked="" value="2"/>');
    expect(count(two, "row-builder-line")).toBe(2);
    expect(two).not.toContain('aria-label="Line 3, left"');
    // The standard row of two lines; "Compact" is that very row and not offered twice, a preset
    // with more or fewer lines not at all.
    expect(two).toContain('<option value="standard" selected="">Standard</option>');
    expect(two).toContain('<option value="columns">Columns</option>');
    expect(two).not.toContain('<option value="accordion"');
    expect(two).not.toContain('<option value="compact"');
    expect(two).not.toContain('<option value="tiles"');
    expect(two).toMatch(/<button type="button" class="secondary-button" disabled="">Reset/);
    const one = render(
      <RowLayoutField
        value={rows(standardLayout(1), 1)}
        language="en"
        onChange={() => undefined}
      />,
    );
    expect(count(one, "row-builder-line")).toBe(1);
    // One line has only its standard row: no template picker, "Reset" brings it back.
    expect(one).not.toContain("row-builder-preset");
    expect(one).toContain("Reset to standard");
  });

  it("shows four lines with a left and a right part each", () => {
    expect(count(html, "row-builder-line")).toBe(4);
    expect(count(html, "row-builder-slot")).toBe(8);
    expect(html).toContain('aria-label="Line 1, left"');
    expect(html).toContain('aria-label="Line 4, right"');
  });

  it("gives every element a chip with its form and a way to hide it, the title none", () => {
    // Fourteen placed elements and the cost, which no template shows, among the hidden ones.
    expect(count(html, "row-chip")).toBe(15);
    expect(html).toContain('aria-label="Form of Context"');
    expect(html).toContain('aria-label="Hide State"');
    expect(html).not.toContain('aria-label="Hide Title"');
    expect(html).toContain('aria-label="Show Cost"');
    const everything = render(
      <RowLayoutField
        value={rows(showElement(showElement(DEFAULT_ROW_LAYOUT, "cost"), "recap"))}
        language="en"
        onChange={() => undefined}
      />,
    );
    expect(everything).toContain("Everything is shown.");
  });

  it("offers hidden elements back and names the preset in use", () => {
    const hidden = render(
      <RowLayoutField
        value={rows(hideElement(DEFAULT_ROW_LAYOUT, "tokens"))}
        language="en"
        onChange={() => undefined}
      />,
    );
    expect(hidden).toContain('aria-label="Show Tokens"');
    expect(hidden).toContain('<option value="" selected="">Your own layout</option>');
    expect(html).toContain('<option value="standard" selected="">Standard</option>');
    expect(html).toMatch(/<button type="button" class="secondary-button" disabled="">Reset/);
  });
});

describe("the builder's line in the settings", () => {
  it("stays closed and names the line count and the template in use, or your own layout", () => {
    const standard = render(
      <RowLayoutSetting
        value={rows(DEFAULT_ROW_LAYOUT)}
        language="en"
        onChange={() => undefined}
      />,
    );
    expect(standard).toContain('aria-expanded="false"');
    expect(standard).toContain("4 lines · Standard");
    const two = render(
      <RowLayoutSetting
        value={rows(presetLayout("columns", 2), 2)}
        language="en"
        onChange={() => undefined}
      />,
    );
    expect(two).toContain("2 lines · Columns");
    expect(count(standard, "row-builder-line")).toBe(0);
    const own = render(
      <RowLayoutSetting
        value={rows(hideElement(DEFAULT_ROW_LAYOUT, "tokens"))}
        language="en"
        onChange={() => undefined}
      />,
    );
    expect(own).toContain("Your own layout");
  });
});

describe("a session running as a sub-agent", () => {
  const session = { subAgent: "hangar-backend", cwd: "C:\\src\\hangar" };

  it("shows the figure with the program's badge on its corner in the avatar form", () => {
    const html = row(presetLayout("avatar"), { session, programName: "Claude Code" });
    expect(html).toMatch(
      /class="session-avatar"[^>]*><span class="session-figure full" title="Claude Code as hangar-backend" data-agent="hangar-backend"><span class="agent-figure full"/,
    );
    expect(html).toMatch(/class="figure-corner" aria-hidden="true"><span class="badge"[^>]*>C</);
  });

  it("shows the figure in a program group too, where the badge itself stays away", () => {
    const plain = row(DEFAULT_ROW_LAYOUT);
    const figured = row(DEFAULT_ROW_LAYOUT, { session });
    expect(count(plain, "session-figure")).toBe(0);
    expect(count(plain, "badge")).toBe(0);
    expect(count(figured, "session-figure")).toBe(1);
    expect(count(figured, "figure-corner")).toBe(1);
  });

  it("leaves a session without one as it was", () => {
    const html = row(presetLayout("avatar"), { session: { subAgent: null, cwd: "C:\\src" } });
    expect(count(html, "session-figure")).toBe(0);
    expect(html).toMatch(/class="session-avatar"[^>]*><span class="badge"/);
  });
});

describe("the cost on the row", () => {
  const withCost = showElement(DEFAULT_ROW_LAYOUT, "cost");

  it("shows the estimated cost as the cost overview writes it, with its name for screen readers", () => {
    const html = row(withCost, { cost: "~$0.42+" });
    expect(count(html, "session-cost")).toBe(1);
    expect(html).toContain("~$0.42+");
    expect(html).toMatch(/class="sr-only">Cost <\/span>/);
  });

  it("shows nothing for a program without usage, and nothing while it is hidden", () => {
    expect(count(row(withCost, { cost: null }), "session-cost")).toBe(0);
    expect(count(row(withCost), "session-cost")).toBe(0);
    expect(count(row(DEFAULT_ROW_LAYOUT, { cost: "~$0.42" }), "session-cost")).toBe(0);
  });

  it("alone does not keep a line that shows nothing else", () => {
    const only = placeElement(DEFAULT_ROW_LAYOUT, "cost", { line: 2, side: "right", index: 0 });
    const html = row(only, { usage: null, cost: null });
    expect(lineClasses(html)).toHaveLength(3);
    expect(lineClasses(row(only, { usage: null, cost: "~$1.00" }))).toHaveLength(4);
  });

  it("shows in the settings' preview once placed", () => {
    const html = render(<RowLayoutPreview plan={planRow(withCost)} language="en" />);
    expect(count(html, "session-cost")).toBe(2);
    expect(html).toContain("~$3.42");
  });
});

describe("the output rate on the row", () => {
  it("shows tokens per second on the title line, the sentence for screen readers", () => {
    const html = row(DEFAULT_ROW_LAYOUT, { speed: { value: 1234, live: true } });
    expect(count(html, "session-speed")).toBe(1);
    expect(count(html, "settled")).toBe(0);
    expect(html).toContain(">1,234 tok/s<");
    expect(html).toContain("Claude Code is writing 1,234 tokens per second");
    // On the title's line, just before the state.
    const title = /class="row-line session-title-row">([\s\S]*?)<\/span><span class="row-line/.exec(
      html,
    );
    expect(title?.[1]).toMatch(/session-speed[\s\S]*session-state/);
  });

  it("keeps the last response's rate, quieter, once it is no longer live", () => {
    const html = row(DEFAULT_ROW_LAYOUT, { speed: { value: 84, live: false } });
    expect(html).toContain('class="session-speed row-fact settled"');
    expect(html).toContain(">84 tok/s<");
    expect(html).toContain("Last response: 84 tokens per second");
    expect(html).not.toContain("is writing");
  });

  it("shows nothing before the first measured response, and nothing while it is hidden", () => {
    expect(count(row(DEFAULT_ROW_LAYOUT, { speed: null }), "session-speed")).toBe(0);
    expect(count(row(DEFAULT_ROW_LAYOUT), "session-speed")).toBe(0);
    expect(row(DEFAULT_ROW_LAYOUT)).not.toContain("tok/s");
    const hidden = hideElement(DEFAULT_ROW_LAYOUT, "speed");
    expect(count(row(hidden, { speed: { value: 84, live: true } }), "session-speed")).toBe(0);
  });

  it("shows in the settings' preview for the working session only", () => {
    const html = render(<RowLayoutPreview plan={planRow(DEFAULT_ROW_LAYOUT)} language="en" />);
    expect(count(html, "session-speed")).toBe(1);
    expect(html).toContain(">84 tok/s<");
  });
});

describe("the test light on the row", () => {
  const at = new Date(2026, 10, 29, 14, 32).getTime();
  const failed: SessionRecap = {
    ...EMPTY_RECAP,
    tests: { tool: "cargo", verdict: "failed", failed: 2, passed: 40, at },
  };
  const passed: SessionRecap = {
    ...EMPTY_RECAP,
    tests: { tool: "vitest", verdict: "passed", failed: 0, passed: 12, at },
  };

  it("shows a red dot with the number of failures beside the state, the summary for screen readers", () => {
    const html = row(DEFAULT_ROW_LAYOUT, { recap: failed });
    expect(html).toContain('class="session-tests row-fact failed"');
    expect(html).toMatch(/class="tests-count" aria-hidden="true">2</);
    expect(html).toContain("Tests failed: 2 of 42 · cargo test · 11/29, 02:32 PM");
    const title = /class="row-line session-title-row">([\s\S]*?)<\/span><span class="row-line/.exec(
      html,
    );
    expect(title?.[1]).toMatch(/session-tests[\s\S]*session-state/);
  });

  it("shows a green dot without a number after a passed run", () => {
    const html = row(DEFAULT_ROW_LAYOUT, { recap: passed });
    expect(html).toContain('class="session-tests row-fact passed"');
    expect(count(html, "tests-count")).toBe(0);
    expect(html).toContain("Tests passed: 12 · Vitest");
  });

  it("shows nothing before a test run, and nothing while it is hidden", () => {
    expect(count(row(DEFAULT_ROW_LAYOUT), "session-tests")).toBe(0);
    expect(count(row(DEFAULT_ROW_LAYOUT, { recap: EMPTY_RECAP }), "session-tests")).toBe(0);
    const hidden = hideElement(DEFAULT_ROW_LAYOUT, "tests");
    expect(count(row(hidden, { recap: failed }), "session-tests")).toBe(0);
  });
});

describe("where was I on the row", () => {
  const withRecap = DEFAULT_ROW_LAYOUT;
  const resting = { chip: "paused" } as const;
  const recap: SessionRecap = {
    task: { kind: "shown", text: "Fix the marker in the drag preview" },
    question: null,
    tests: null,
    restored: false,
  };

  it("shows in the standard row at the start of the load's line while the session rests", () => {
    const html = row(DEFAULT_ROW_LAYOUT, { ...resting, recap });
    // The load's line was there anyway: the row does not grow.
    expect(lineClasses(html)).toHaveLength(4);
    const third = html.split('class="row-line')[3] ?? "";
    expect(third).toMatch(/session-recap[\s\S]*session-load/);
    expect(html).toContain(">Fix the marker in the drag preview<");
    expect(html).toContain("Last task: Fix the marker in the drag preview");
  });

  it("stays away while the session works, unless it was read back after a restart", () => {
    expect(count(row(DEFAULT_ROW_LAYOUT, { recap }), "session-recap")).toBe(0);
    const restored = row(DEFAULT_ROW_LAYOUT, { recap: { ...recap, restored: true } });
    expect(count(restored, "session-recap")).toBe(1);
    for (const chip of ["asks", "done", "ended", "failed"] as const) {
      expect(count(row(DEFAULT_ROW_LAYOUT, { chip, recap }), "session-recap"), chip).toBe(1);
    }
    // Without the load (an ended session) the line holds the recap alone.
    const ended = row(DEFAULT_ROW_LAYOUT, { chip: "ended", usage: null, recap });
    expect(lineClasses(ended)).toHaveLength(4);
    expect(lineClasses(row(DEFAULT_ROW_LAYOUT, { usage: null, recap }))).toHaveLength(3);
  });

  it("keeps the row's height between responses when the load is off", () => {
    // A running session without the load: the recap would stand alone on its line and make the
    // row grow at every pause, so it waits for a restart or the process's end.
    for (const chip of ["paused", "done", "asks"] as const) {
      const html = row(DEFAULT_ROW_LAYOUT, { chip, usage: null, recap });
      expect(count(html, "session-recap"), chip).toBe(0);
      expect(lineClasses(html), chip).toHaveLength(3);
    }
    const restored = row(DEFAULT_ROW_LAYOUT, {
      chip: "done",
      usage: null,
      recap: { ...recap, restored: true },
    });
    expect(count(restored, "session-recap")).toBe(1);
    expect(
      count(row(DEFAULT_ROW_LAYOUT, { chip: "failed", usage: null, recap }), "session-recap"),
    ).toBe(1);
  });

  it("rings a bell while a question is open, quieter for one open when Hangar quit", () => {
    const live = row(withRecap, {
      chip: "asks",
      recap: { ...recap, question: { kind: "permission", restored: false } },
    });
    expect(live).toContain('class="session-recap row-fact asks"');
    expect(live).toContain("Waiting for your permission. Last task:");
    const before = row(withRecap, {
      ...resting,
      recap: { ...recap, question: { kind: "question", restored: true } },
    });
    expect(before).toContain('class="session-recap row-fact asked"');
    expect(before).toContain("A question was open when Hangar quit");
  });

  it("names a hidden task without its text, and shows nothing without a task or question", () => {
    const hidden = row(withRecap, { ...resting, recap: { ...recap, task: { kind: "hidden" } } });
    expect(hidden).toContain(">Task hidden<");
    expect(count(row(withRecap, { ...resting, recap: EMPTY_RECAP }), "session-recap")).toBe(0);
    expect(count(row(withRecap, resting), "session-recap")).toBe(0);
    const off = hideElement(DEFAULT_ROW_LAYOUT, "recap");
    expect(count(row(off, { ...resting, recap }), "session-recap")).toBe(0);
  });

  it("shows in the settings' preview for the waiting session only, with its red test light", () => {
    const html = render(<RowLayoutPreview plan={planRow(withRecap)} language="en" />);
    expect(count(html, "session-recap")).toBe(1);
    expect(html).toContain("Update the pricing table");
    expect(html).not.toContain("Fix dragging in the row builder");
    expect(count(html, "tests-count")).toBe(1);
  });
});

describe("the sub-agent count beside the title", () => {
  const dot = <span className="subagent-count">2</span>;
  const besideTitle =
    /<span class="session-name"><span class="session-title">hangar<\/span><span class="subagent-count">2<\/span><\/span>/;

  /** The markup of the line that holds the title. */
  function titleLine(html: string): string {
    const lines = html.split('<span class="row-line');
    return lines.find((line) => line.includes('class="session-title"')) ?? "";
  }

  it("stands right after the title, in the title's line, in every template", () => {
    for (const preset of ROW_PRESETS) {
      const html = row(presetLayout(preset), { badge: PROGRAM, titleCount: dot });
      expect(count(html, "subagent-count"), preset).toBe(1);
      expect(html, preset).toMatch(besideTitle);
      expect(titleLine(html), preset).toMatch(/^ session-title-row/);
      expect(titleLine(html), preset).toContain('class="subagent-count"');
    }
  });

  it("stays beside the title when the title stands at a line's right edge or after a crown", () => {
    const right = parseRowLayout({ lines: [{ left: ["state"], right: ["signs", "title"] }] });
    expect(row(right, { titleCount: dot })).toMatch(besideTitle);
    const crowned = row(DEFAULT_ROW_LAYOUT, {
      beforeTitle: <span className="lead-crown" />,
      titleCount: dot,
    });
    expect(crowned).toMatch(/class="lead-crown"><\/span><span class="session-name">/);
    expect(crowned).toMatch(besideTitle);
  });

  it("is no longer drawn on the program's badge or the avatar", () => {
    for (const preset of ["avatar", "card"] as const) {
      const html = row(presetLayout(preset), { badge: PROGRAM, titleCount: dot });
      const avatar = /<span class="session-avatar"[\s\S]*?<span class="state-dot"><\/span>/.exec(
        html,
      );
      expect(avatar?.[0], preset).toBeDefined();
      expect(avatar?.[0], preset).not.toContain("subagent-count");
      expect(count(html, "badge-anchor"), preset).toBe(0);
    }
  });

  it("adds nothing without a count, the title keeps its room alone", () => {
    for (const html of [row(DEFAULT_ROW_LAYOUT, { titleCount: null }), row(DEFAULT_ROW_LAYOUT)]) {
      expect(count(html, "subagent-count")).toBe(0);
      expect(html).toContain(
        '<span class="session-name"><span class="session-title">hangar</span></span>',
      );
    }
  });
});

describe("pin and the away sentence (ADR 0042)", () => {
  it("shows a quiet pin before the title only for a pinned session", () => {
    const pinned = row(DEFAULT_ROW_LAYOUT, { pinned: true });
    expect(count(pinned, "session-pin")).toBe(1);
    expect(pinned).toContain("Pinned");
    expect(pinned.indexOf("session-pin")).toBeLessThan(pinned.indexOf('class="session-title"'));
    expect(count(row(DEFAULT_ROW_LAYOUT), "session-pin")).toBe(0);
    expect(count(row(DEFAULT_ROW_LAYOUT, { pinned: false }), "session-pin")).toBe(0);
  });

  it("says what changed while away below the row's lines, with a name for screen readers", () => {
    const html = row(DEFAULT_ROW_LAYOUT, { away: "Done · Files changed: 3 · Waiting for you" });
    expect(count(html, "row-away")).toBe(1);
    expect(html).toContain("Done · Files changed: 3 · Waiting for you");
    expect(html).toContain("While you were away:");
    expect(html.indexOf("row-away")).toBeGreaterThan(html.lastIndexOf("row-line"));
  });

  it("adds no line without a sentence", () => {
    expect(count(row(DEFAULT_ROW_LAYOUT, { away: null }), "row-away")).toBe(0);
    expect(count(row(DEFAULT_ROW_LAYOUT, { away: "" }), "row-away")).toBe(0);
    expect(count(row(DEFAULT_ROW_LAYOUT), "row-away")).toBe(0);
  });
});
