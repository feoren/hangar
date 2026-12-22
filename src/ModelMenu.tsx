// The models of a program row in "New session" (ADR 0022): a flyout beside the row with the
// program's own models and the models of the local servers that run. It opens when the pointer
// rests on the row or with Right arrow (ProgramRow.tsx); a click starts the session with that
// model, while the row itself keeps starting with the program's default. A model that takes
// reasoning efforts opens them in a submenu beside it the same way (resting pointer, Right arrow);
// a click on the model starts with the program's own effort, a click on a level with that one.
// A cloud provider with a stored key (ADR 0038) lists the models picked last, each with the
// effort it last started with, then "Top 20", a submenu of the provider's most used models with
// their rank and the source they come from (a link to the provider's rankings, which the license
// of the data asks for), and "Search model …", which opens the search over its whole list
// (CloudModelPicker.tsx). The flyout is fixed to the window (PopupMenu), since the group's body
// scrolls.
//
// Each source has a heading with its mark. A local model's row reads at a glance: its name (cut
// in the middle when long, whole in the tooltip), "loaded" as a tag of its own, its size and the
// traffic light as colored dots plus a word. Models that fit come first, then by name
// (modelMenuRows.ts); from ten models on a filter field sits at the top.

import { useEffect, useState, type ReactNode, type RefObject } from "react";

import type { CloudProviderId, LocalServerId, ModelSource, SessionModel } from "./api";
import { isCloudProvider, RANKING_PAGES, topSourceText } from "./cloudModels";
import { getCurrentLanguage, useT, type Translate } from "./i18n";
import { GlobeIcon, PlusIcon } from "./icons";
import { ServerMark } from "./LocalLlmBadges";
import {
  effortLabel,
  hintText,
  LOCAL_SERVERS,
  SERVER_NAMES,
  type FitLevel,
  type InstallServer,
  type ModelEntry,
  type ModelSection,
  startFailedText,
} from "./localLlm";
import { memoryView, modelTooltip } from "./memorySplit";
import { MemorySplitBar, MemorySplitRoom } from "./MemorySplitBar";
import { fitDots, fitLabel } from "./modelFit";
import { formatSize } from "./modelHub";
import {
  filterSections,
  MODEL_FILTER_FROM,
  modelCount,
  shortModelName,
  sortModelEntries,
  entryKey,
  openedLights,
} from "./modelMenuRows";
import { PopupMenu, type PopupItem } from "./PopupMenu";
import type { ModelPreset } from "./modelPresets";
import type { StartStatus } from "./useLocalLlm";

function isLocalSource(source: ModelSource): source is LocalServerId {
  return LOCAL_SERVERS.some((id) => id === source);
}

/** A section's mark: the server's own for a local one, a globe for the cloud. */
function sourceMark(source: ModelSource): ReactNode {
  return (
    <span className="menu-heading-mark" aria-hidden="true">
      {isLocalSource(source) ? <ServerMark id={source} size={12} /> : <GlobeIcon size={12} />}
    </span>
  );
}

/**
 * The end of a local model's row: "loaded" as a tag, the size, and the light as dots in its
 * color plus its word, so it never relies on color alone. Below it, where that is known, how the
 * model is split over VRAM, RAM and SSD.
 */
function localMeta(entry: ModelEntry, t: Translate, language: string): ReactNode {
  const fit = entry.fit;
  if (fit === undefined) return undefined;
  const memory = memoryView(entry);
  const tags = (
    <span className="model-meta">
      {entry.loaded && <span className="model-loaded">{t("model.loaded")}</span>}
      <span className="model-size">
        {entry.size === undefined ? "" : formatSize(entry.size, language)}
      </span>
      <span className={`model-fit fit-${fit.level}`}>
        <span className="model-fit-dots" aria-hidden="true">
          {fitDots(fit.level)}
        </span>
        <span className="model-fit-word">{fitLabel(fit.level, t)}</span>
      </span>
    </span>
  );
  // Magnitude's figures come a moment after its list: their room is there from the start.
  const later = memory === null && entry.model.source === "magnitude";
  if (memory === null && !later) return tags;
  return (
    <span className="model-meta-lines">
      {tags}
      {memory === null ? <MemorySplitRoom /> : <MemorySplitBar view={memory} />}
    </span>
  );
}

/**
 * A model's efforts as submenu rows; the program's own one says "Default" quietly. Without
 * efforts, no submenu.
 */
function effortItems(
  program: string,
  entry: ModelEntry,
  onPick: (model: SessionModel) => void,
  t: Translate,
): PopupItem[] {
  return entry.efforts.map((effort): PopupItem => {
    const label = effortLabel(effort, t);
    return {
      type: "action",
      key: `effort:${effort}`,
      label,
      ...(effort === entry.defaultEffort ? { detail: t("model.effortDefault") } : {}),
      title: t("model.startWithEffort", { program, model: entry.label, effort: label }),
      run: () => {
        onPick({ ...entry.model, effort });
      },
    };
  });
}

/** The model "Remove …" was picked for. */
export interface RemovableModel {
  id: string;
  label: string;
  server: "ollama" | "magnitude";
}

/** What the cloud rows do: open the search over a provider's models, and the top list's source. */
export interface CloudActions {
  onSearch: (provider: CloudProviderId) => void;
  /** Opens the provider's rankings page from the top list's source line. */
  onOpenRanking?: (provider: CloudProviderId) => void;
  /** The UI language, for the day in the top list's source line. */
  language?: string;
  /** The flyout opened: a chance to ask for a newer top list. */
  onShown?: () => void;
  /** "Add model …" of a local server: opens the search on Hugging Face (AddModelDialog.tsx). */
  onAddModel?: (server: InstallServer) => void;
  /** "Remove …" of an Ollama or Magnitude download: opens the confirmation. */
  onRemoveModel?: (model: RemovableModel) => void;
  /** "Start server" under a hint: starts a server Hangar can start (local_start.rs). */
  onStartServer?: (server: LocalServerId) => void;
  /** Whether a server is being started or its last start failed ([`useStartStatus`]). */
  startStatus?: (server: LocalServerId) => StartStatus | undefined;
}

/**
 * One model row: a click starts with it; loaded local models say so quietly, a cloud model picked
 * lately names the effort it starts with; its efforts open in a submenu.
 */
function modelItem(
  program: string,
  key: string,
  entry: ModelEntry,
  onPick: (model: SessionModel) => void,
  t: Translate,
  icon?: ReactNode,
  onRemove?: (model: RemovableModel) => void,
): PopupItem {
  const efforts = effortItems(program, entry, onPick, t);
  // A download of Ollama or Magnitude can be removed again; its submenu holds only that.
  const source = entry.model.source;
  const removal: PopupItem[] =
    entry.removable === true &&
    onRemove !== undefined &&
    (source === "ollama" || source === "magnitude")
      ? [
          {
            type: "action",
            key: "remove",
            label: t("hf.remove", { server: SERVER_NAMES[source] }),
            title: t("hf.removeHint", { model: entry.label, server: SERVER_NAMES[source] }),
            run: () => {
              onRemove({ id: entry.model.id, label: entry.label, server: source });
            },
          },
        ]
      : [];
  const effort = entry.model.effort;
  const fit = entry.fit;
  const language = getCurrentLanguage();
  // A local model carries its tags at the row's end; a cloud model names its effort quietly.
  const meta = localMeta(entry, t, language);
  const detail =
    fit === undefined
      ? entry.loaded
        ? t("model.loaded")
        : effort !== undefined
          ? effortLabel(effort, t)
          : ""
      : "";
  const short = shortModelName(entry.label);
  const start =
    effort === undefined
      ? t("model.startWith", { program, model: entry.label })
      : t("model.startWithEffort", {
          program,
          model: entry.label,
          effort: effortLabel(effort, t),
        });
  return {
    type: "action",
    key,
    label: entry.label,
    ...(short === null ? {} : { shortLabel: short }),
    ...(icon === undefined ? {} : { icon }),
    ...(detail === "" ? {} : { detail }),
    ...(meta === undefined ? {} : { meta }),
    title:
      fit === undefined || !isLocalSource(source)
        ? start
        : `${start}
${modelTooltip(entry, source, t, language)}`,
    ...(efforts.length > 0
      ? { submenu: { label: t("model.effortMenu", { model: entry.label }), items: efforts } }
      : removal.length > 0
        ? { submenu: { label: t("hf.modelMenu", { model: entry.label }), items: removal } }
        : {}),
    run: () => {
      onPick(entry.model);
    },
  };
}

/**
 * The top list as a submenu row: rank and name per model, then the source and its day, which
 * opens the provider's rankings (the data's license asks for the attribution).
 */
function topItem(
  program: string,
  provider: CloudProviderId,
  section: ModelSection,
  onPick: (model: SessionModel) => void,
  cloud: CloudActions,
  t: Translate,
): PopupItem[] {
  const top = section.top;
  if (top === undefined || top.entries.length === 0) return [];
  const count = top.entries.length;
  const models = top.entries.map((entry, index) =>
    modelItem(
      program,
      `top:${entry.model.id}`,
      entry,
      onPick,
      t,
      <span className="menu-rank">
        {index + 1}
        <span className="sr-only">. </span>
      </span>,
    ),
  );
  // Without a day to name (a time no date holds) the link to the source still stands.
  const source =
    topSourceText(provider, top.list, cloud.language ?? "en", t) || RANKING_PAGES[provider];
  return [
    {
      type: "action",
      key: `${provider}:top`,
      label: t("model.top", { count }),
      title: t("model.topHint", { provider: section.heading, count }),
      opensSubmenu: true,
      submenu: {
        label: t("model.topMenu", { provider: section.heading, count }),
        items: [
          ...models,
          { type: "separator", key: "top:separator" },
          {
            type: "action",
            key: "top:source",
            label: source,
            quiet: true,
            title: t("model.topSourceHint", { url: RANKING_PAGES[provider] }),
            run: () => {
              cloud.onOpenRanking?.(provider);
            },
          },
        ],
      },
      run: () => undefined,
    },
  ];
}

/** A cloud section's own rows after its models: the top list and the search. */
function cloudItems(
  program: string,
  section: ModelSection,
  onPick: (model: SessionModel) => void,
  cloud: CloudActions,
  t: Translate,
): PopupItem[] {
  const provider = section.source;
  if (!isCloudProvider(provider) || section.search !== true) return [];
  return [
    ...topItem(program, provider, section, onPick, cloud, t),
    {
      type: "action",
      key: `${provider}:search`,
      label: t("model.searchCloud"),
      title: t("model.searchCloudHint", { provider: section.heading }),
      run: () => {
        cloud.onSearch(provider);
      },
    },
  ];
}

/** A local section's own row after its models: "Add model …" while its server can take one. */
function addItems(
  section: ModelSection,
  cloud: CloudActions | undefined,
  t: Translate,
): PopupItem[] {
  const server = section.add;
  const onAdd = cloud?.onAddModel;
  if (server === undefined || onAdd === undefined) return [];
  return [
    {
      type: "action",
      key: `${server}:add`,
      label: t("hf.addModel"),
      icon: (
        <span className="menu-add-icon" aria-hidden="true">
          <PlusIcon size={13} />
        </span>
      ),
      accent: true,
      title: t("hf.addModelHint", { server: section.heading }),
      run: () => {
        onAdd(server);
      },
    },
  ];
}

/**
 * A server that does not run but has a hint: the sentence ("LM Studio runs, but its server is
 * off ...") as a note under its heading, and, where Hangar can start the server safely, a button.
 */
function hintItems(
  section: ModelSection,
  cloud: CloudActions | undefined,
  t: Translate,
): PopupItem[] {
  const hint = section.hint;
  if (hint === undefined) return [];
  const onStart = cloud?.onStartServer;
  const text = hintText(hint.server, hint.state, t, onStart !== undefined);
  if (text === null) return [];
  const status = cloud?.startStatus?.(hint.server);
  const starting = status === "starting";
  return [
    { type: "note", key: `${hint.server}:hint`, label: text },
    ...(status === "failed" || status === "slow"
      ? [
          {
            type: "note",
            key: `${hint.server}:failed`,
            label:
              status === "slow"
                ? t("localLlm.startSlow", { name: SERVER_NAMES[hint.server] })
                : startFailedText(hint.server, t),
          } satisfies PopupItem,
        ]
      : []),
    ...(hint.state.startable === true && onStart !== undefined
      ? [
          {
            type: "action",
            key: `${hint.server}:start`,
            // The visible state of a start under way; the row cannot be used twice.
            label: starting ? t("localLlm.starting") : t("localLlm.startServer"),
            accent: !starting,
            disabled: starting,
            run: () => {
              onStart(hint.server);
            },
          } satisfies PopupItem,
        ]
      : []),
  ];
}

/**
 * The presets at the top ("Fast and cheap", ...): one click starts with the model and effort
 * the preset names, which the quiet detail shows.
 */
function presetItems(
  program: string,
  presets: readonly ModelPreset[],
  onPick: (model: SessionModel) => void,
  t: Translate,
): PopupItem[] {
  if (presets.length === 0) return [];
  return [
    { type: "heading", key: "heading:presets", label: t("preset.heading") },
    ...presets.map((preset): PopupItem => {
      const effort = preset.model.effort;
      const model =
        effort === undefined
          ? preset.modelLabel
          : `${preset.modelLabel} · ${effortLabel(effort, t)}`;
      const name = t(preset.nameKey);
      return {
        type: "action",
        key: `preset:${preset.id}`,
        label: name,
        detail: model,
        title: t("preset.startWith", { program, preset: name, model }),
        run: () => {
          onPick(preset.model);
        },
      };
    }),
  ];
}

/**
 * The menu's rows: the presets first, then a heading per section and its models; loaded local
 * models say so quietly, a cloud model picked lately names the effort it starts with. Without
 * `cloud` a cloud section shows only its models picked last. `opened` holds the lights the flyout
 * opened with ([`openedLights`]), so no row moves while it is open.
 */
export function modelMenuItems(
  program: string,
  sections: readonly ModelSection[],
  onPick: (model: SessionModel) => void,
  t: Translate,
  cloud?: CloudActions,
  presets: readonly ModelPreset[] = [],
  opened?: ReadonlyMap<string, FitLevel>,
): PopupItem[] {
  // Once, above the first models it is about.
  const noted = sections.find(
    (section) => section.note !== undefined && section.entries.length > 0,
  );
  const rows = sections.flatMap((section): PopupItem[] => {
    const extra = [
      ...(cloud === undefined ? [] : cloudItems(program, section, onPick, cloud, t)),
      ...addItems(section, cloud, t),
      ...hintItems(section, cloud, t),
    ];
    if (section.entries.length === 0 && extra.length === 0) return [];
    return [
      {
        type: "heading",
        key: `heading:${section.source}`,
        label: section.heading,
        icon: sourceMark(section.source),
      },
      ...(section === noted
        ? [
            {
              type: "note",
              key: "local:note",
              label: t("model.isolatedStart", { program }),
            } satisfies PopupItem,
          ]
        : []),
      ...sortModelEntries(section.entries, getCurrentLanguage(), opened).map((entry): PopupItem =>
        modelItem(program, entryKey(entry), entry, onPick, t, undefined, cloud?.onRemoveModel),
      ),
      ...extra,
    ];
  });
  return [...presetItems(program, presets, onPick, t), ...rows];
}

/** Gap between a row and its flyout. */
const FLYOUT_GAP = 4;

/** A flyout's top left corner, and the y its bottom goes to when it does not fit below. */
export interface FlyoutPlace {
  x: number;
  y: number;
  flipAbove: number;
}

/**
 * Where a flyout beside a row goes: right of it and level with its top; where the window ends
 * below, it ends at the row's bottom instead (PopupMenu then keeps it inside the window).
 */
export function flyoutPlace(row: { right: number; top: number; bottom: number }): FlyoutPlace {
  return { x: row.right + FLYOUT_GAP, y: row.top, flipAbove: row.bottom };
}

export function ModelFlyout(props: {
  program: string;
  sections: readonly ModelSection[];
  place: FlyoutPlace;
  /** Opened with the keyboard: the first model takes the focus. */
  autoFocus: boolean;
  /** The row: clicking it does not count as a click outside. */
  anchor: RefObject<HTMLElement | null>;
  onPick: (model: SessionModel) => void;
  /** The cloud rows: search and the way to Settings. */
  cloud?: CloudActions;
  /** The presets at the top of the menu; none: no preset rows. */
  presets?: readonly ModelPreset[];
  /** Left arrow or Escape: back to the row. */
  onBack: () => void;
  /** A model was picked (`action`) or the flyout was dismissed (Tab, click outside, ...). */
  onClose: (reason: "action" | "dismiss") => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [opened] = useState(() => openedLights(props.sections));
  const onShown = props.cloud?.onShown;
  useEffect(() => {
    onShown?.();
    // Once per opening; a new callback while open asks nothing new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const filtering = query.trim() !== "";
  const items = modelMenuItems(
    props.program,
    filterSections(props.sections, query),
    props.onPick,
    t,
    props.cloud,
    // While filtering only models count; the quick picks come back with an empty field.
    filtering ? [] : props.presets,
    opened,
  );
  const shownItems: PopupItem[] =
    filtering && items.length === 0
      ? [
          {
            type: "note",
            key: "filter:none",
            label: t("model.filterNone", { query: query.trim() }),
          },
        ]
      : items;
  return (
    <PopupMenu
      items={shownItems}
      filter={
        modelCount(props.sections) >= MODEL_FILTER_FROM
          ? {
              value: query,
              label: t("model.filterLabel"),
              placeholder: t("model.filterPlaceholder"),
              onChange: setQuery,
            }
          : undefined
      }
      label={t("model.menuNamed", { name: props.program })}
      position={props.place}
      flipAbove={props.place.flipAbove}
      anchor={props.anchor}
      className="model-menu"
      autoFocus={props.autoFocus}
      onBack={props.onBack}
      onClose={props.onClose}
    />
  );
}
