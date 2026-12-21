import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";

import { ACCOUNT_CHANGED } from "./api";
import { GalleryDialog } from "./GalleryDialog";
import { closeGallery, refreshAvailability, useGalleryRequest } from "./galleryStore";

interface Props {
  /** After the gallery closed: focus back to the terminal. */
  onClosed: () => void;
  /** Opens Settings on the account (the gallery closes first). */
  onSignIn: () => void;
}

/**
 * Renders the gallery where the app asked for it (`openGallery`) and asks again whether the
 * chosen server has one whenever the account's server may have changed.
 */
export function GalleryHost({ onClosed, onSignIn }: Props) {
  const request = useGalleryRequest();

  useEffect(() => {
    let stop: (() => void) | null = null;
    let disposed = false;
    try {
      listen(ACCOUNT_CHANGED, () => {
        void refreshAvailability();
      })
        .then((unlisten) => {
          if (disposed) unlisten();
          else stop = unlisten;
        })
        .catch(() => undefined);
    } catch {
      // Outside Tauri (browser preview) there is no event.
    }
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);

  if (request === null) return null;
  return (
    <GalleryDialog
      view={request.view}
      kind={request.kind}
      onClose={() => {
        closeGallery();
        onClosed();
      }}
      onSignIn={onSignIn}
    />
  );
}
