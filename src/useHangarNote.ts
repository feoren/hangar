// Hangar Note's status (ADR 0026, ADR 0037): whether it is installed and which later commands it
// takes, for the sidebar's logo, the session menu, the settings and the notes panel's mode. Asked
// once and again whenever the window gets the focus, since it may have been installed or removed
// meanwhile; one call per window decides. `null` until the first answer; anything but the
// expected answer means not installed.

import { useCallback, useEffect, useState } from "react";

import { api } from "./api";
import { NOT_INSTALLED, parseNoteAppStatus, type NoteAppStatus } from "./notesMode";

export function useNoteAppStatus(): [NoteAppStatus | null, () => void] {
  const [status, setStatus] = useState<NoteAppStatus | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let alive = true;
    const look = () => {
      api
        .hangarNoteStatus()
        .then((answer) => {
          if (alive) setStatus(parseNoteAppStatus(answer));
        })
        .catch(() => {
          if (alive) setStatus(NOT_INSTALLED);
        });
    };
    look();
    window.addEventListener("focus", look);
    return () => {
      alive = false;
      window.removeEventListener("focus", look);
    };
  }, [round]);
  /** Asks again now, e.g. after Hangar Note answered that it is gone. */
  const recheck = useCallback(() => {
    setRound((value) => value + 1);
  }, []);
  return [status, recheck];
}
