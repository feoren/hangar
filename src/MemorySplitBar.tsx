// The memory bar of a local model: one narrow bar, split into VRAM, RAM and SSD, with its figures
// in words beside it. Solid: the model is loaded and its server reports it. Hatched: an estimate,
// and the words say "about". The same bar stands in the agents' model menu, in the servers' menu
// and in the model search. The bar repeats the words, so assistive technology skips it.

import { getCurrentLanguage, useT } from "./i18n";
import { memoryText, type MemoryKind, type MemoryView } from "./memorySplit";

export function MemorySplitBar({ view, title }: { view: MemoryView; title?: string }) {
  const t = useT();
  return (
    <span className={view.measured ? "mem-split measured" : "mem-split"} title={title}>
      <span className="mem-bar" aria-hidden="true">
        {view.segments.map((segment) => (
          <span
            key={segment.kind}
            className={`mem-part mem-${segment.kind}`}
            style={{ flexGrow: segment.bytes }}
          />
        ))}
      </span>
      <span className="mem-text">{memoryText(view, t, getCurrentLanguage())}</span>
    </span>
  );
}

/**
 * An empty bar's room, so a row keeps its height until its figures arrive; `text` says meanwhile
 * what is known.
 */
export function MemorySplitRoom({ text }: { text?: string }) {
  return (
    <span className="mem-split mem-room" aria-hidden={text === undefined}>
      <span className="mem-bar" />
      <span className="mem-text">{text ?? "\u00a0"}</span>
    </span>
  );
}

/** A segment's color as a small square, for the legend. */
export function MemoryKey({ kind }: { kind: MemoryKind }) {
  return <span className={`mem-key mem-${kind}`} aria-hidden="true" />;
}
