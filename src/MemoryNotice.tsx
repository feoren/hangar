import { useT } from "./i18n";
import { CloseIcon } from "./icons";
import type { MemoryState } from "./resourceLimits";
import { formatMemory } from "./resources";

/**
 * All sessions together hold more memory than the limit the person set. Nothing is stopped; the
 * notice goes by itself once the memory fell well below the limit.
 */
export function MemoryNotice({
  state,
  language,
  onOpenLimit,
  onClose,
}: {
  state: MemoryState;
  language: string;
  onOpenLimit: () => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <div className="link-notice" role="status">
      <span>
        {t("limits.memoryOver", {
          used: formatMemory(state.used, language),
          limit: formatMemory(state.limit, language),
        })}
      </span>
      <div className="link-actions">
        <button type="button" className="secondary-button" onClick={onOpenLimit}>
          {t("limits.change")}
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t("error.dismiss")}
          title={t("error.dismiss")}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}
