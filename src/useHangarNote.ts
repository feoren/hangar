// Whether Hangar Note is installed (ADR 0026), for the sidebar's logo, the session menu and the
// setting where the logo goes. Asked once and again whenever the window gets the focus, since it
// may have been installed or removed meanwhile; anything but `true` means no.

import { useEffect, useState } from "react";

import { api } from "./api";

export function useHangarNoteInstalled(): boolean {
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    let alive = true;
    const look = () => {
      api
        .hangarNoteStatus()
        .then((answer) => {
          if (alive) setInstalled(answer === true);
        })
        .catch(() => {
          if (alive) setInstalled(false);
        });
    };
    look();
    window.addEventListener("focus", look);
    return () => {
      alive = false;
      window.removeEventListener("focus", look);
    };
  }, []);
  return installed;
}
