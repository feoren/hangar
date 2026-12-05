import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createTranslator, I18nContext, type Language } from "./i18n";
import { LinkDialog, LinkGroupDialog } from "./LinkDialog";
import type { LinkBoxSummary } from "./linkBoxes";
import type { PendingDelivery } from "./linkCards";
import { LinkBox, LinkRailEdge, linkMarkText, pendingLines, summaryLines } from "./LinkMark";
import type { LinkGroup } from "./links";
import type { SessionView } from "./sessions";

const LOOK = { kind: "letters", text: "C", color: "#d97757" } as const;

function render(element: ReactElement, language: Language = "en"): string {
  return renderToStaticMarkup(
    <I18nContext.Provider value={createTranslator(language)}>{element}</I18nContext.Provider>,
  );
}

function session(id: number, title: string): SessionView {
  return {
    id,
    profileId: "claude",
    title,
    cwd: `/work/${title}`,
    status: "running",
    exitCode: null,
    createdAt: 0,
  };
}

const group: LinkGroup = {
  id: 1,
  color: 3,
  askFirst: false,
  braked: false,
  brake: "none",
  budgetLeft: 20,
  budget: 20,
  pendingIntroductions: [],
  members: [
    { session: 1, name: "app", role: "member" },
    { session: 2, name: "web", role: "member" },
  ],
};

const none = () => Promise.resolve(null);

const QUIET: LinkBoxSummary = { waiting: 0, working: 0, messages: 0, holdsActive: false };

interface BoxOptions {
  braked?: boolean;
  pending?: readonly PendingDelivery[];
  language?: Language;
  menuOpen?: boolean;
  open?: boolean;
  summary?: LinkBoxSummary;
  treeLast?: boolean;
}

function box({
  braked = false,
  pending = [],
  language = "en",
  menuOpen = false,
  open = true,
  summary = QUIET,
  treeLast = false,
}: BoxOptions = {}): string {
  return render(
    <LinkBox
      group={4}
      color={3}
      members={3}
      braked={braked}
      pending={pending}
      menuOpen={menuOpen}
      onMenu={() => undefined}
      open={open}
      onToggle={() => undefined}
      summary={summary}
      treeLast={treeLast}
    >
      <li className="session">row</li>
    </LinkBox>,
    language,
  );
}

const onTheWay: PendingDelivery[] = [
  { id: 7, fromName: "app", toName: "web", text: "Please run the tests\nand report" },
  { id: 8, fromName: null, toName: "docs", text: "You are linked with other agents" },
];

describe("the link box", () => {
  it("holds the rows in a list item in the group's color", () => {
    const html = box();
    expect(html).toMatch(/^<li class="link-box" style="--link-color:var\(--link-3\)">/);
    expect(html).toMatch(
      /class="link-box-rows" aria-labelledby="[^"]+"><li class="session">row<\/li><\/ul><\/li>$/,
    );
  });

  it("names the group with its size, a button that opens the group's menu", () => {
    const html = box();
    // The name starts with the visible label (WCAG 2.5.3).
    expect(html).toMatch(
      /class="link-box-label">Link group · 3<\/span><span class="sr-only">: Link group with 3 sessions<\/span>/,
    );
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(box({ menuOpen: true })).toMatch(/aria-haspopup="menu" aria-expanded="true"/);
    expect(box({ language: "de" })).toMatch(
      /class="link-box-label">Verbund · 3<\/span><span class="sr-only">: Verbund mit 3 Sessions<\/span>/,
    );
    // The list of rows is named by the same label.
    const label = /<span id="([^"]+)" class="link-box-label">/.exec(html)?.[1];
    expect(html).toContain(`aria-labelledby="${label ?? "?"}"`);
  });

  it("folds with a chevron at the head's right that says what it does", () => {
    const html = box();
    expect(html).toMatch(
      /<button type="button" class="link-box-toggle" aria-label="Sessions in the link group" aria-expanded="true" aria-controls="([^"]+)" title="Collapse">/,
    );
    const controls = /aria-controls="([^"]+)"/.exec(html)?.[1];
    expect(html).toContain(`<ul id="${controls ?? "?"}" class="link-box-rows"`);
    const folded = box({ open: false, language: "de" });
    expect(folded).toContain('aria-label="Sessions im Verbund" aria-expanded="false"');
    expect(folded).toContain('title="Ausklappen"');
    // Folded, the rows go and only the head stays; the list stays for aria-controls.
    expect(folded).toMatch(/^<li class="link-box closed"/);
    expect(folded).toMatch(/class="link-box-rows" aria-labelledby="[^"]+" hidden=""><\/ul><\/li>$/);
    expect(folded).not.toContain("row</li>");
  });

  it("dashes its frame and says why while the brake holds", () => {
    const html = box({ braked: true });
    expect(html).toMatch(/^<li class="link-box braked"/);
    expect(html).toContain("Link group with 3 sessions, messages wait for your click");
  });

  it("counts the messages on their way, quietly, and lists them in the tooltip", () => {
    const html = box({ pending: onTheWay });
    expect(html).toContain('<span class="link-box-pending">2 on the way</span>');
    expect(html).toContain("app to web: Please run the tests");
    expect(html).toContain("Hangar to docs: You are linked with other agents");
    // Screen readers get the list as the button's description.
    expect(html).toMatch(/aria-describedby="[^"]+"/);
    expect(box({ pending: onTheWay, language: "de" })).toContain("2 in Zustellung");
    // Nothing on the way: no count, no description.
    expect(box()).not.toContain("link-box-pending");
    expect(box()).not.toContain("aria-describedby");
  });

  it("cuts a long first line in the tooltip", () => {
    const long = [{ id: 1, fromName: "app", toName: "web", text: "x".repeat(200) }];
    const [line] = pendingLines(long, createTranslator("en"));
    expect(line).toBe(`app to web: ${"x".repeat(59)}…`);
  });

  it("says in short what waits and works in a folded box", () => {
    const summary = { waiting: 1, working: 2, messages: 3, holdsActive: false };
    const html = box({ open: false, summary });
    expect(html).toContain(
      '<span class="link-box-count waiting" aria-hidden="true"><span class="dot attention"></span>1</span>',
    );
    expect(html).toContain(
      '<span class="link-box-count working" aria-hidden="true"><span class="dot"></span>2</span>',
    );
    expect(html).toContain('<span class="link-box-count messages" aria-hidden="true">');
    // Read out, and the description of the chevron.
    expect(html).toMatch(
      /<span id="([^"]+)" class="sr-only">Waiting: 1, Working: 2, Waiting messages: 3<\/span>.*aria-describedby="\1"/s,
    );
    expect(html).toContain('title="Waiting: 1\nWorking: 2\nWaiting messages: 3"');
    // Open, the rows say it themselves.
    expect(box({ summary })).not.toContain("link-box-summary");
    // Only what there is.
    const waiting = box({ open: false, summary: { ...QUIET, waiting: 2 } });
    expect(waiting).toContain("link-box-count waiting");
    expect(waiting).not.toContain("link-box-count working");
    expect(box({ open: false })).not.toContain("link-box-summary");
  });

  it("stands in for the session on screen when it folds it away", () => {
    const html = box({ open: false, summary: { ...QUIET, holdsActive: true } });
    expect(html).toContain('<div class="link-box-head holds-active">');
    expect(html).toMatch(
      /<span id="([^"]+)" class="sr-only">Holds the active session<\/span>.*aria-describedby="\1"/s,
    );
    // Open, the active row shows itself.
    expect(box({ summary: { ...QUIET, holdsActive: true } })).toContain(
      '<div class="link-box-head">',
    );
  });

  it("ends the group's tree at its head only while folded", () => {
    expect(box({ open: false, treeLast: true })).toMatch(/^<li class="link-box closed tree-last"/);
    expect(box({ treeLast: true })).toMatch(/^<li class="link-box" /);
  });

  it("writes one line per fact for the tooltip", () => {
    const t = createTranslator("de");
    expect(summaryLines({ waiting: 1, working: 0, messages: 2, holdsActive: true }, t)).toEqual([
      "Wartend: 1",
      "Wartende Nachrichten: 2",
      "Enthält die aktive Session",
    ]);
    expect(summaryLines(QUIET, t)).toEqual([]);
  });

  it("is decoration in the rail, whose buttons name the link", () => {
    const rail = render(
      <LinkRailEdge piece={{ color: 3, braked: false, first: true, last: true }} />,
    );
    expect(rail).toContain('class="rail-link-edge start end"');
    expect(rail).toContain('aria-hidden="true"');
    expect(
      render(<LinkRailEdge piece={{ color: 3, braked: true, first: false, last: false }} />),
    ).toContain('class="rail-link-edge braked"');
  });

  it("names the member for screen readers, and the brake", () => {
    const mark = { group: 1, color: 0, name: "web", braked: false, lead: false };
    expect(linkMarkText(mark, createTranslator("en"))).toBe("Linked as “web”");
    expect(linkMarkText(mark, createTranslator("de"))).toBe("Verknüpft als „web“");
    expect(linkMarkText({ ...mark, braked: true }, createTranslator("en"))).toContain(
      "messages wait for your click",
    );
  });
});

describe("LinkDialog", () => {
  it("lists the sessions that can be linked with the chosen one checked", () => {
    const html = render(
      <LinkDialog
        candidates={[session(1, "app"), session(3, "relay")]}
        initial={[1]}
        badgeFor={() => LOOK}
        programOf={() => "Claude Code"}
        unattended={new Set([3])}
        selectKey="Ctrl"
        onLink={none}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Link sessions");
    expect(html.match(/type="checkbox"/g)?.length).toBe(2);
    expect(html.match(/checked=""/g)?.length).toBe(1);
    expect(html).toContain("relay");
    expect(html).toContain("Ctrl+click");
    // Each member names its program, its mode without prompts and its folder.
    expect(html).toContain("Claude Code · without prompts · ");
    expect(html).toContain("Claude Code · work/app");
    // The unattended member is not chosen yet: no note.
    expect(html).not.toContain("so “Ask before pasting” is on");
    // One chosen: nothing to link yet.
    expect(html).toMatch(/<button type="button" class="primary-button" disabled="">Link<\/button>/);
  });

  it("says so when no other session can join", () => {
    const html = render(
      <LinkDialog
        candidates={[session(1, "app")]}
        initial={[1]}
        badgeFor={() => LOOK}
        programOf={() => "Codex CLI"}
        unattended={new Set()}
        selectKey="⌘"
        onLink={none}
        onClose={() => undefined}
      />,
      "de",
    );
    expect(html).toContain("Gerade kann keine andere Session verknüpft werden.");
    expect(html).not.toContain('type="checkbox"');
    // Nothing to select: no tip about selecting.
    expect(html).not.toContain("+Klick");
  });

  it("says what a lead does only once one is picked", () => {
    const leadHelp = "The lead hands out tasks";
    const html = render(
      <LinkGroupDialog
        group={{
          id: 1,
          color: 0,
          askFirst: false,
          braked: false,
          brake: "none",
          budgetLeft: 20,
          budget: 20,
          pendingIntroductions: [],
          members: [
            { session: 1, name: "app", role: "member" },
            { session: 2, name: "web", role: "member" },
          ],
        }}
        titleOf={(id) => `s${String(id)}`}
        onSave={none}
        onClose={() => undefined}
      />,
    );
    expect(html).not.toContain(leadHelp);
    const led = render(
      <LinkGroupDialog
        group={{
          id: 1,
          color: 0,
          askFirst: false,
          braked: false,
          brake: "none",
          budgetLeft: 20,
          budget: 20,
          pendingIntroductions: [],
          members: [
            { session: 1, name: "app", role: "lead" },
            { session: 2, name: "web", role: "member" },
          ],
        }}
        titleOf={(id) => `s${String(id)}`}
        onSave={none}
        onClose={() => undefined}
      />,
    );
    expect(led).toContain(leadHelp);
  });
});

describe("LinkGroupDialog", () => {
  it("offers each member's name and the toggle, off by default", () => {
    const html = render(
      <LinkGroupDialog
        group={group}
        titleOf={(id) => (id === 1 ? "App" : "Web")}
        onSave={none}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('aria-label="Name of App"');
    expect(html).toContain('value="web"');
    expect(html).toContain("Ask before pasting");
    expect(html).not.toMatch(/type="checkbox" checked=""/);
    expect(html).toContain("background:var(--link-3)");
    expect(html).not.toContain('role="alert"');
  });

  it("shows the toggle on for a group that asks first", () => {
    const html = render(
      <LinkGroupDialog
        group={{ ...group, askFirst: true }}
        titleOf={() => "x"}
        onSave={none}
        onClose={() => undefined}
      />,
      "de",
    );
    expect(html).toMatch(/type="checkbox" checked=""/);
    expect(html).toContain("Vor dem Einfügen fragen");
  });
});

describe("LinkDialog with an agent that runs without prompts", () => {
  it("says that the group will ask first", () => {
    const html = render(
      <LinkDialog
        candidates={[session(1, "app"), session(3, "relay")]}
        initial={[1, 3]}
        badgeFor={() => LOOK}
        programOf={() => "Codex CLI"}
        unattended={new Set([3])}
        selectKey="Ctrl"
        onLink={none}
        onClose={() => undefined}
      />,
      "de",
    );
    expect(html).toContain("Deshalb ist „Vor dem Einfügen fragen“ an");
    expect(html).toContain("Codex CLI · ohne Rückfragen · ");
  });

  it("grows a member's group: groups to merge with, sessions to add, no lead choice", () => {
    const other: LinkGroup = {
      ...group,
      id: 2,
      members: [
        { session: 5, name: "docs", role: "member" },
        { session: 6, name: "shop", role: "lead" },
      ],
    };
    const html = render(
      <LinkDialog
        candidates={[session(3, "relay")]}
        groups={[other]}
        group={group}
        onJoin={none}
        initial={[]}
        badgeFor={() => LOOK}
        programOf={() => "Claude Code"}
        unattended={new Set()}
        selectKey="Ctrl"
        onLink={none}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Add sessions to this link group, or merge it with another link group.");
    expect(html).toContain("Merge with link group: docs, shop");
    expect(html).toContain("Add session");
    // One session to add is enough; nothing is checked at the start.
    expect(html.match(/type="checkbox"/g)?.length).toBe(1);
    expect(html).not.toContain('checked=""');
    expect(html).not.toContain("No lead");
    expect(html).toContain("Ctrl+click");
  });

  it("says when a growing group would hold too many", () => {
    const seven: LinkGroup = {
      ...group,
      members: Array.from({ length: 7 }, (_, index) => ({
        session: 10 + index,
        name: `m${String(index)}`,
        role: "member" as const,
      })),
    };
    const html = render(
      <LinkDialog
        candidates={[session(3, "relay"), session(4, "web")]}
        group={seven}
        initial={[3, 4]}
        badgeFor={() => LOOK}
        programOf={() => "Claude Code"}
        unattended={new Set()}
        selectKey="Ctrl"
        onLink={none}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("A link group takes at most 8 sessions.");
    expect(html).toMatch(/class="primary-button" disabled=""/);
  });
});

describe("LinkGroupDialog help", () => {
  it("says what the names are for", () => {
    const html = render(
      <LinkGroupDialog group={group} titleOf={() => "x"} onSave={none} onClose={() => undefined} />,
    );
    expect(html).toContain("These are the names the agents use to address each other.");
  });
});
