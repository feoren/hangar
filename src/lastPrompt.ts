// The user's last prompt in an agent session, shown above its terminal; a click scrolls back to
// where it was sent. Which submitted lines count is decided here, without xterm.

/** Characters of a prompt kept for the bar; the full text stays in the tooltip up to this. */
export const LAST_PROMPT_MAX = 2000;

/**
 * Programs that keep the user's last prompt in view themselves (Claude Code pins it above its
 * conversation): Hangar's bar would show the same line twice there.
 */
const OWN_LAST_PROMPT: ReadonlySet<string> = new Set(["claude"]);

/** Whether a session of this program gets Hangar's last prompt bar above its terminal. */
export function needsLastPromptBar(profileId: string): boolean {
  return !OWN_LAST_PROMPT.has(profileId);
}

/**
 * The header line Hangar puts above every message it delivers for another agent, a partner project
 * or itself (links.rs `compose`, partners.rs `compose`).
 */
const DELIVERED = /^\s*\[Message from (?:Hangar |agent "|project ")/;

/** Whether a submitted text is a message Hangar delivered, not something the person asked for. */
export function isDeliveredMessage(text: string): boolean {
  return DELIVERED.test(text);
}

/**
 * A submitted line worth showing as "your last prompt": not empty, not a slash command, not a
 * one-character answer to a menu or a yes/no question ("1", "y") and not a message Hangar
 * delivered (`isDeliveredMessage`).
 */
export function promptWorthShowing(line: string): string | null {
  const text = line.replace(/\s+/g, " ").trim();
  if (text.length < 2 || text.startsWith("/") || isDeliveredMessage(text)) return null;
  return text.length > LAST_PROMPT_MAX ? `${text.slice(0, LAST_PROMPT_MAX - 1)}…` : text;
}
