import { describe, expect, it } from "vitest";

import { noteSendRows, parseNoteSends, type NoteSend } from "./noteSends";

const send = (id: number, session: number, source: string | null = null): NoteSend => ({
  id,
  session,
  source,
  text: `text ${String(id)}`,
  at: 1_700_000_000_000 + id,
});

describe("parseNoteSends", () => {
  it("reads the backend's cards and leaves out malformed ones", () => {
    expect(
      parseNoteSends([
        send(1, 4, "Daily review"),
        send(2, 4),
        { ...send(3, 4), id: 0 },
        { ...send(4, 4), id: 1.5 },
        { ...send(5, 4), text: "  " },
        { ...send(6, 4), source: "" },
        { ...send(7, 4), source: 5 },
        { ...send(8, 4), session: "4" },
        { ...send(9, 4), at: Number.NaN },
        null,
        "card",
      ]),
    ).toEqual([send(1, 4, "Daily review"), send(2, 4)]);
    expect(parseNoteSends({ sends: [] })).toEqual([]);
    expect(parseNoteSends(undefined)).toEqual([]);
  });
});

describe("noteSendRows", () => {
  const title = (source: string | null) =>
    source === null ? "From Hangar Note" : `From Hangar Note: ${source}`;

  it("puts each card below its own session, oldest first, with Hangar Note in its head", () => {
    const rows = noteSendRows([send(1, 4, "Daily"), send(2, 7), send(3, 4)], new Set(), title);
    expect([...rows.keys()]).toEqual([4, 7]);
    expect(rows.get(4)?.map((card) => [card.id, card.title, card.text])).toEqual([
      [1, "From Hangar Note: Daily", "text 1"],
      [3, "From Hangar Note", "text 3"],
    ]);
    expect(rows.get(7)?.[0]?.at).toBe(1_700_000_000_002);
  });

  it("leaves out the cards the person just discarded", () => {
    const rows = noteSendRows([send(1, 4), send(2, 4), send(3, 7)], new Set([2, 3]), title);
    expect([...rows.keys()]).toEqual([4]);
    expect(rows.get(4)?.map((card) => card.id)).toEqual([1]);
  });
});
