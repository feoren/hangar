// "Show waiting sessions" (ADR 0042): the sessions that need an answer, visited oldest first. The
// button above the session list and Ctrl+Shift+A use this order, so the session that has waited
// longest comes first and each further press moves on to the next one. Pure.

/**
 * The session to show next, from the sessions that wait for an answer and since when (epoch
 * milliseconds, `WaitMonitor.waitingSince`). The oldest first; from a waiting session the next
 * younger one, and after the youngest the oldest again. Ties keep the lower id first, so the
 * order never flickers. `null` when none waits.
 */
export function nextWaitingSession(
  since: ReadonlyMap<number, number>,
  activeId: number | null,
): number | null {
  const order = [...since.entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0]).map(([id]) => id);
  if (order.length === 0) return null;
  const at = activeId === null ? -1 : order.indexOf(activeId);
  return order[(at + 1) % order.length] ?? null;
}
