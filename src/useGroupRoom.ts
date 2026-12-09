// The height the sidebar's open groups (Second Brain, Recently opened, New session) may share: the
// sidebar's height without its fixed parts (header, system bar, footer, splitters, closed groups)
// and without the session list's minimum. layout.ts fitGroupHeights spreads it over the groups.

import { useLayoutEffect, useState, type RefObject } from "react";

import { SESSION_LIST_MIN } from "./layout";

/** Marks an open group whose height the sidebar sets; it does not count as a fixed part. */
const SIZED_ATTRIBUTE = "data-sized";

/** Height of the sidebar's fixed parts: every child in the flow but the list and sized groups. */
export function measureGroupRoom(root: HTMLElement, list: HTMLElement): number {
  let fixed = 0;
  for (const child of root.children) {
    if (!(child instanceof HTMLElement) || child === list || child.hasAttribute(SIZED_ATTRIBUTE)) {
      continue;
    }
    const style = getComputedStyle(child);
    if (style.position === "absolute" || style.position === "fixed" || style.display === "none") {
      continue;
    }
    fixed +=
      child.getBoundingClientRect().height +
      (Number.parseFloat(style.marginTop) || 0) +
      (Number.parseFloat(style.marginBottom) || 0);
  }
  return Math.floor(root.clientHeight - fixed - SESSION_LIST_MIN);
}

/**
 * Follows the room while the sidebar is expanded: the window's height changes the sidebar's, a
 * fixed part that comes or goes (an update notice, a group folding) changes the list's. Infinity
 * until it is measured, so nothing is cut before then.
 */
export function useGroupRoom(
  root: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
  active: boolean,
): number {
  const [room, setRoom] = useState(Infinity);
  useLayoutEffect(() => {
    const sidebar = root.current;
    const sessions = list.current;
    if (!active || sidebar === null || sessions === null) return;
    const measure = () => {
      setRoom(measureGroupRoom(sidebar, sessions));
    };
    // Measured before the first paint, so an overlong group never flashes.
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(sidebar);
    observer.observe(sessions);
    return () => {
      observer.disconnect();
    };
  }, [root, list, active]);
  return room;
}

/** The height `element` takes in a column, its vertical margins included. */
function outerHeight(element: Element): number {
  const style = getComputedStyle(element);
  return (
    element.getBoundingClientRect().height +
    (Number.parseFloat(style.marginTop) || 0) +
    (Number.parseFloat(style.marginBottom) || 0)
  );
}

/** Height a group's section needs for its head and every child of its body. */
export function measureContentHeight(section: HTMLElement, body: HTMLElement): number {
  const style = getComputedStyle(body);
  const head = section.getBoundingClientRect().height - body.getBoundingClientRect().height;
  let height =
    head +
    (Number.parseFloat(style.paddingTop) || 0) +
    (Number.parseFloat(style.paddingBottom) || 0);
  for (const child of body.children) height += outerHeight(child);
  return Math.ceil(height);
}

/**
 * The height a group needs for its whole content (head, rows and the body's padding), measured
 * while it is open; `undefined` until then. Recently opened never grows past it, so no empty space
 * stays below its last row. Pass the returned ref to the group's section.
 */
export function useContentHeight(): [(element: HTMLElement | null) => void, number | undefined] {
  const [section, setSection] = useState<HTMLElement | null>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const body = section?.querySelector<HTMLElement>(".group-body");
    if (section === null || !body) return;
    const measure = () => {
      // A closed group shows no rows: the height it needs is measured once it opens.
      if (!body.hidden) setHeight(measureContentHeight(section, body));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    // The rows change with the entries; the section with its open state.
    const sizes = new ResizeObserver(measure);
    const observe = () => {
      sizes.disconnect();
      sizes.observe(section);
      for (const child of body.children) sizes.observe(child);
    };
    observe();
    // The group holds one list per kind of entry; each comes with its first entry and goes with
    // its last.
    const lists = new MutationObserver(() => {
      observe();
      measure();
    });
    lists.observe(body, { childList: true });
    return () => {
      sizes.disconnect();
      lists.disconnect();
    };
  }, [section]);
  // Without a section (no entries) a height measured before means nothing.
  return [setSection, section === null ? undefined : height];
}
