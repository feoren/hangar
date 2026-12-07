// Settings, "Providers": which agent can use which model source (OpenRouter and the local servers).
// The answer comes from the catalog through the profiles (modelSupport.ts); a "no" names its
// reason, a source nobody has looked at yet says "not checked". Programs found on this machine
// come first, the others sit behind a disclosure. The note above says when each source shows up in
// New session, so the table needs no explanation of its own.

import type { Profile } from "./api";
import { useT, type Translate } from "./i18n";
import {
  MODEL_SOURCES,
  REASON_KEYS,
  SOURCE_NAMES,
  supportRows,
  type SupportRow,
} from "./modelSupport";
import { Advanced, SettingsGroup } from "./SettingsParts";

function Cell({
  row,
  source,
  t,
}: {
  row: SupportRow;
  source: (typeof MODEL_SOURCES)[number];
  t: Translate;
}) {
  const support = row.support[source];
  return (
    <td className="source-cell" data-state={support.state}>
      <span className="source-state">
        {support.state === "yes"
          ? t("providers.matrixYes")
          : support.state === "no"
            ? t("providers.matrixNo")
            : t("providers.matrixUnchecked")}
      </span>
      {support.state === "no" && (
        <span className="source-reason">{t(REASON_KEYS[support.reason])}</span>
      )}
    </td>
  );
}

function Rows({ rows, label }: { rows: readonly SupportRow[]; label: string }) {
  const t = useT();
  return (
    <table className="source-table" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">{t("providers.matrixAgent")}</th>
          {MODEL_SOURCES.map((source) => (
            <th key={source} scope="col">
              {SOURCE_NAMES[source]}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <th scope="row" className="source-agent">
              {row.name}
            </th>
            {MODEL_SOURCES.map((source) => (
              <Cell key={source} row={row} source={source} t={t} />
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ModelSourceTable({ profiles }: { profiles: readonly Profile[] }) {
  const t = useT();
  const { installed, other } = supportRows(profiles);
  if (installed.length === 0 && other.length === 0) return null;
  const title = t("providers.matrixTitle");
  return (
    <SettingsGroup setting="modelSources" title={title} description={t("providers.matrixHelp")}>
      <div className="source-table-wrap">
        {installed.length > 0 && <Rows rows={installed} label={title} />}
        {other.length > 0 && (
          <Advanced
            defaultOpen={installed.length === 0}
            summary={t("providers.matrixNotInstalled", { count: other.length })}
          >
            <Rows rows={other} label={t("providers.matrixNotInstalled", { count: other.length })} />
          </Advanced>
        )}
      </div>
    </SettingsGroup>
  );
}
