// The third-party notices (THIRD_PARTY_NOTICES.md, built into the backend) split into the parts
// the licenses dialog filters: one per heading, so a search for a package shows that package's
// entry with its license and copyright lines, and a search for a license text's name shows it.

/** One part of the notices: a heading with everything up to the next heading. */
export interface NoticeSection {
  text: string;
  /** `text` in lower case, compared with the search words. */
  lower: string;
}

const HEADING = /^#{1,3} /;
const FENCE = /^`{3,}/;

/**
 * The parts of the notices, in order. Headings inside a code block (a license text may hold
 * Markdown of its own) do not start a part.
 */
export function noticeSections(text: string): NoticeSection[] {
  const sections: NoticeSection[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    const joined = current.join("\n").trim();
    if (joined !== "") sections.push({ text: joined, lower: joined.toLowerCase() });
    current = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const marker = FENCE.exec(line)?.[0];
    if (marker !== undefined) {
      if (fence === null) fence = marker;
      else if (marker.length >= fence.length && line.trim() === marker) fence = null;
    } else if (fence === null && HEADING.test(line)) {
      flush();
    }
    current.push(line);
  }
  flush();
  return sections;
}

/** The parts that hold every word of `query` (any case); all parts for an empty query. */
export function filterSections(
  sections: readonly NoticeSection[],
  query: string,
): readonly NoticeSection[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return sections;
  return sections.filter((section) => words.every((word) => section.lower.includes(word)));
}
