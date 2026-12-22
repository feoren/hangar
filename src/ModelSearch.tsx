// "Find and install models" from a server's badge in the top bar: the "Add model" dialog, whose
// focus goes back to that badge when it closes. Without a session there is no terminal that
// could take it, so it would land on the page.

import { AddModelDialog } from "./AddModelDialog";
import type { InstallServer } from "./localLlm";

export function ModelSearch({ server, onClose }: { server: InstallServer; onClose: () => void }) {
  return (
    <AddModelDialog
      server={server}
      onClose={() => {
        document.querySelector<HTMLElement>(`.local-llm-badge[data-server="${server}"]`)?.focus();
        onClose();
      }}
    />
  );
}
