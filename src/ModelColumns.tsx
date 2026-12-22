// The columns of the model search: model, speed, memory, download, action. A grid with the class
// `hf-table` takes their widths from the longest text each can get in this language, so they are
// right before the first model is there, and the list and the foot of the dialog share them.

import { useT, type Translate } from "./i18n";
import type { FitLevel, InstallServer } from "./localLlm";
import { fitLabel } from "./modelFit";
import { QUALITY_LABELS } from "./modelVariants";

interface Props {
  server: InstallServer;
  language: string;
}

const FIT_LEVELS: readonly FitLevel[] = ["green", "yellow", "red", "unknown"];

function widestTexts({ server, language }: Props, t: Translate) {
  const figure = new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(88.8);
  const split = ["VRAM", "RAM", ...(server === "magnitude" ? ["SSD"] : [])]
    .map((name) => `${figure}\u00a0GB\u00a0${name}`)
    .join(" · ");
  return {
    speed: FIT_LEVELS.map((level) => fitLabel(level, t)),
    memory: [t("split.about", { split })],
    size: QUALITY_LABELS.map((label) => t(label)),
    action: [
      t("hf.installShort"),
      t("hf.running"),
      t("hf.installed"),
      t("hf.cancel"),
      t("common.close"),
    ],
  };
}

/** The heading row of the list. */
export function ColumnHead(props: Props) {
  const t = useT();
  const widest = widestTexts(props, t);
  return (
    <div role="rowgroup" className="hf-head-group">
      <div role="row" className="hf-row hf-columns">
        <span role="columnheader" className="hf-what">
          {t("hf.col.model")}
        </span>
        <span role="columnheader" className="hf-speed">
          {t("hf.col.speed")}
          <Widest texts={widest.speed} />
        </span>
        <span role="columnheader" className="hf-memory">
          {t("hf.col.memory")}
          <Widest texts={widest.memory} />
        </span>
        <span role="columnheader" className="hf-size">
          {t("hf.col.download")}
          <Widest texts={widest.size} />
        </span>
        <span role="columnheader" className="hf-action">
          <span className="sr-only">{t("hf.installShort")}</span>
          <Widest texts={widest.action} />
        </span>
      </div>
    </div>
  );
}

/** The same widths without a heading, for a grid below the list. Not seen, not read out. */
export function ColumnWidths(props: Props) {
  const t = useT();
  const widest = widestTexts(props, t);
  return (
    <div className="hf-row hf-columns hf-widths" aria-hidden="true">
      <span className="hf-what" />
      <span className="hf-speed">
        <Widest texts={[t("hf.col.speed"), ...widest.speed]} />
      </span>
      <span className="hf-memory">
        <Widest texts={[t("hf.col.memory"), ...widest.memory]} />
      </span>
      <span className="hf-size">
        <Widest texts={[t("hf.col.download"), ...widest.size]} />
      </span>
      <span className="hf-action">
        <Widest texts={widest.action} />
      </span>
    </div>
  );
}

/** Texts that only give their column its width (drawn by the style sheet, without height). */
function Widest({ texts }: { texts: readonly string[] }) {
  return (
    <span className="hf-widest" aria-hidden="true">
      {texts.map((text) => (
        <span key={text} data-text={text} />
      ))}
    </span>
  );
}
