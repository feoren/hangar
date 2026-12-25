import { api } from "./api";
import { useT } from "./i18n";
import { BrainIcon, CoffeeIcon, GlobeIcon, SidePanelIcon, SnippetIcon } from "./icons";
import { LocalLlmBadges } from "./LocalLlmBadges";
import type { InstallServer, LocalLlmState } from "./localLlm";
import { formatShortcut, SHORTCUT_LABELS } from "./shortcuts";
import { useWebsiteStatus } from "./useWebsiteStatus";

/**
 * The bar above the work area, as tall as the sidebar's header so the line below both runs through
 * at one height: the active session's name on the left and, on the right above it, whether the
 * local model servers run, the link to Hangar's website with whether it answers, the support link
 * and, outermost, the switch for the right panel (which has its own tabs).
 */
export function MainBar(props: {
  /** The active session's name, `null` without one (the home screen). */
  title: string | null;
  /** Whether the right panel is on screen in this window. */
  sideOpen: boolean;
  /** Opens the right panel on its last tab (or brings the detached panel up); open: closes it. */
  onToggleSide: () => void;
  /** Whether the support link shows: not for people on a paid plan (teamPlan.ts). */
  support?: boolean;
  /** The local servers' state (useLocalLlm.ts); `null` or missing: no badges. */
  localLlm?: LocalLlmState | null;
  /** The badges' menu: "Find and install models" and "Settings" (LocalLlmBadges.tsx). */
  onAddModel?: (server: InstallServer) => void;
  onServerSettings?: () => void;
  /**
   * The second brain of the active session's project (ADR 0040), left of the panel switch;
   * `null` or missing without a session or where it is not offered.
   */
  brain?: { shown: boolean; onToggle: () => void } | null;
  /** Opens the snippet picker; `null` or missing while no session can take a text. */
  onSnippets?: (() => void) | null;
}) {
  const t = useT();
  const label = t("side.label");
  const coffeeLabel = t("sidebar.coffee");
  const website = useWebsiteStatus();
  // The state in words too, so the dot's color is never the only sign.
  const websiteLabel = t(
    website === "up"
      ? "sidebar.websiteUp"
      : website === "down"
        ? "sidebar.websiteDown"
        : "sidebar.website",
  );
  return (
    <div className="main-bar">
      <span className="main-bar-title" title={props.title ?? undefined}>
        {props.title}
      </span>
      <LocalLlmBadges
        state={props.localLlm ?? null}
        onAddModel={props.onAddModel}
        onSettings={props.onServerSettings}
      />
      <button
        type="button"
        className="main-bar-website"
        data-status={website}
        aria-label={websiteLabel}
        title={websiteLabel}
        onClick={() => {
          api.openWebUrl(WEBSITE_URL).catch((error: unknown) => {
            console.warn("could not open the website", error);
          });
        }}
      >
        <span className="main-bar-website-dot" aria-hidden="true" />
        <GlobeIcon size={13} />
      </button>
      {props.support !== false && (
        <button
          type="button"
          className="main-bar-coffee"
          title={coffeeLabel}
          onClick={() => {
            api.openWebUrl(SUPPORT_URL).catch((error: unknown) => {
              console.warn("could not open the support page", error);
            });
          }}
        >
          <CoffeeIcon size={14} />
          <span className="main-bar-coffee-text">{coffeeLabel}</span>
        </button>
      )}
      {props.onSnippets != null && (
        <button
          type="button"
          className="icon-button"
          aria-label={t("snippets.insert")}
          title={`${t("snippets.insert")} (${formatShortcut(SHORTCUT_LABELS.snippets, t)})`}
          onClick={props.onSnippets}
        >
          <SnippetIcon size={15} />
        </button>
      )}
      {props.brain != null && (
        <button
          type="button"
          className="icon-button main-bar-brain"
          aria-label={props.brain.shown ? t("brain.close") : t("brain.openProject")}
          aria-pressed={props.brain.shown}
          title={props.brain.shown ? t("brain.close") : t("brain.openProject")}
          onClick={props.brain.onToggle}
        >
          <BrainIcon size={15} />
        </button>
      )}
      <button
        type="button"
        className="icon-button main-bar-toggle"
        aria-label={label}
        aria-pressed={props.sideOpen}
        title={label}
        onClick={props.onToggleSide}
      >
        <SidePanelIcon />
      </button>
    </div>
  );
}

/** Hangar's website, opened in the default browser; shown on every plan. */
export const WEBSITE_URL = "https://hangar.feoren.com";

/** The project's Buy Me a Coffee page, opened in the default browser. */
export const SUPPORT_URL = "https://buymeacoffee.com/feoren";

/**
 * The name the bar shows: the session's marker emoji and title, `null` without a session to name
 * (the home view passes none, even while sessions run behind it).
 */
export function barTitle(
  session: { title: string; marker?: { emoji: string | null } | null } | undefined,
): string | null {
  if (session === undefined) return null;
  return [session.marker?.emoji, session.title].filter(Boolean).join(" ");
}
