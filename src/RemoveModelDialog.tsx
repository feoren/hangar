// Removing a model from Ollama (one installed from Hugging Face) or from Magnitude (one it
// downloaded itself), wiki page `model-install`: one question, then the program deletes it from
// its own folder. LM Studio has no documented way to delete a model.

import { useId, useState } from "react";

import { api } from "./api";
import { Dialog } from "./Dialog";
import { useT } from "./i18n";
import { SERVER_NAMES } from "./localLlm";
import { hubErrorText, parseHubError, type HubError } from "./modelHub";

export function RemoveModelDialog(props: {
  server: "ollama" | "magnitude";
  /** The id the server lists (`hf.co/owner/repo:QUANT`, `hf:owner/repo/file.gguf`). */
  model: string;
  /** Answers like `api.modelInstallRemove`; a seam for the tests. */
  remove?: (model: string) => Promise<unknown>;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const remove = props.remove ?? ((model: string) => api.modelInstallRemove(props.server, model));
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<HubError | null>(null);
  const server = SERVER_NAMES[props.server];
  return (
    <Dialog labelledBy={`${id}-title`} className="hf-remove" onClose={props.onClose}>
      <h2 id={`${id}-title`}>{t("hf.removeTitle")}</h2>
      <p>
        {props.server === "magnitude"
          ? t("hf.removeBodyMagnitude", { model: props.model })
          : t("hf.removeBody", { model: props.model, server })}
      </p>
      {error !== null && (
        <p className="error-text" role="alert">
          {hubErrorText(error, server, t)}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="secondary-button" data-autofocus onClick={props.onClose}>
          {t("common.cancel")}
        </button>
        <button
          type="button"
          className="primary-button danger"
          disabled={working}
          onClick={() => {
            setWorking(true);
            setError(null);
            remove(props.model)
              .then(() => {
                props.onRemoved();
              })
              .catch((failure: unknown) => {
                setError(parseHubError(failure));
                setWorking(false);
              });
          }}
        >
          {t("hf.removeConfirm")}
        </button>
      </div>
    </Dialog>
  );
}
