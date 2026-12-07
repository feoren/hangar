// Removing a model that was installed from Hugging Face in Ollama (wiki page `model-install`):
// one question, then Ollama deletes it from its own folder. Only for Ollama; LM Studio has no
// documented way to delete a model.

import { useId, useState } from "react";

import { api } from "./api";
import { Dialog } from "./Dialog";
import { useT } from "./i18n";
import { SERVER_NAMES } from "./localLlm";
import { hubErrorText, parseHubError, type HubError } from "./modelHub";

export function RemoveModelDialog(props: {
  /** The id Ollama lists, `hf.co/owner/repo:QUANT`. */
  model: string;
  /** Answers like `api.modelInstallRemove`; a seam for the tests. */
  remove?: (model: string) => Promise<unknown>;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const remove = props.remove ?? api.modelInstallRemove;
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<HubError | null>(null);
  const server = SERVER_NAMES.ollama;
  return (
    <Dialog labelledBy={`${id}-title`} className="hf-remove" onClose={props.onClose}>
      <h2 id={`${id}-title`}>{t("hf.removeTitle")}</h2>
      <p>{t("hf.removeBody", { model: props.model, server })}</p>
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
