// What the window offers for GitHub (ADR 0032): whether issues can be listed for the start folder,
// and which sessions' worktree branches can become a pull request. Both only ask the backend;
// the backend remembers the sign-in, so asking often costs gh one call every few minutes.

import { useCallback, useEffect, useRef, useState } from "react";

import { api, type Worktree } from "./api";
import { parsePrOffer, parseReadiness, type ReadyPrOffer } from "./github";

/** The start folder's answer is asked again after this long (a `gh auth login` meanwhile). */
export const READINESS_REFRESH_MS = 5 * 60_000;
/** Every worktree branch is looked at again after this long, besides on its own changes. */
export const OFFER_REFRESH_MS = 60_000;

/**
 * `owner/name` when the GitHub functions work for `folder`, otherwise `null` (also while not
 * known yet and for no folder).
 */
export function useGithubRepo(folder: string | null): string | null {
  const [answer, setAnswer] = useState<{ folder: string; repo: string | null } | null>(null);
  useEffect(() => {
    if (folder === null) return;
    let alive = true;
    const ask = () => {
      api.githubStatus(folder).then(
        (value) => {
          const readiness = parseReadiness(value);
          if (alive) {
            setAnswer({ folder, repo: readiness?.state === "ready" ? readiness.repo : null });
          }
        },
        () => {
          if (alive) setAnswer({ folder, repo: null });
        },
      );
    };
    ask();
    const timer = window.setInterval(ask, READINESS_REFRESH_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [folder]);
  return answer !== null && answer.folder === folder ? answer.repo : null;
}

export interface WorktreeSession {
  id: number;
  worktree: Worktree;
  /** The session's attention state: when it changes, the agent may have committed. */
  state: string;
}

/** Changes that come close together are asked about in one go, after this pause. */
export const OFFER_BATCH_MS = 2000;

/**
 * The sessions whose worktree branch has commits ahead of its base and can become a pull request,
 * by session id. Only a session whose attention state or worktree changed is asked again, a
 * burst of changes together after [`OFFER_BATCH_MS`]; every [`OFFER_REFRESH_MS`] all are asked.
 */
export function usePrOffers(
  sessions: readonly WorktreeSession[],
): ReadonlyMap<number, ReadyPrOffer> {
  const [offers, setOffers] = useState<ReadonlyMap<number, ReadyPrOffer>>(() => new Map());
  const latest = useRef(sessions);
  /** What each session was last seen as (`state` and worktree path). */
  const seen = useRef(new Map<number, string>());
  const pending = useRef(new Set<number>());
  const timer = useRef<number | null>(null);
  const alive = useRef(true);
  /** The newest question per session: an older answer that arrives late is dropped. */
  const asking = useRef(new Map<number, number>());
  const questions = useRef(0);

  const flush = useCallback(() => {
    timer.current = null;
    const ids = pending.current;
    pending.current = new Set();
    const asked = latest.current.filter((session) => ids.has(session.id));
    questions.current += 1;
    const question = questions.current;
    for (const session of asked) asking.current.set(session.id, question);
    void Promise.all(
      asked.map(async (session) => {
        try {
          const offer = parsePrOffer(await api.githubPrOffer(session.worktree));
          return [session.id, offer?.kind === "ready" ? offer : null] as const;
        } catch {
          return [session.id, null] as const;
        }
      }),
    ).then((answers) => {
      if (!alive.current) return;
      setOffers((current) => {
        const next = new Map(current);
        for (const [id, offer] of answers) {
          if (asking.current.get(id) !== question) continue;
          if (offer === null) next.delete(id);
          else next.set(id, offer);
        }
        return sameOffers(current, next) ? current : next;
      });
    });
  }, []);

  const schedule = useCallback(
    (ids: Iterable<number>) => {
      for (const id of ids) pending.current.add(id);
      if (pending.current.size > 0 && timer.current === null) {
        timer.current = window.setTimeout(flush, OFFER_BATCH_MS);
      }
    },
    [flush],
  );

  // After every render: the sessions that are new or changed since they were last seen.
  useEffect(() => {
    latest.current = sessions;
    const changed: number[] = [];
    const present = new Set<number>();
    for (const session of sessions) {
      present.add(session.id);
      const mark = `${session.state}\n${session.worktree.path}`;
      if (seen.current.get(session.id) !== mark) {
        seen.current.set(session.id, mark);
        changed.push(session.id);
      }
    }
    for (const id of [...seen.current.keys()]) {
      if (present.has(id)) continue;
      seen.current.delete(id);
      asking.current.delete(id);
    }
    schedule(changed);
  });

  useEffect(() => {
    alive.current = true;
    const refresh = window.setInterval(() => {
      schedule(latest.current.map((session) => session.id));
    }, OFFER_REFRESH_MS);
    return () => {
      alive.current = false;
      window.clearInterval(refresh);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    };
  }, [schedule]);

  // Sessions that went away drop their offer at once, before the next answer.
  const ids = new Set(sessions.map((session) => session.id));
  return [...offers.keys()].every((id) => ids.has(id))
    ? offers
    : new Map([...offers].filter(([id]) => ids.has(id)));
}

function sameOffers(
  a: ReadonlyMap<number, ReadyPrOffer>,
  b: ReadonlyMap<number, ReadyPrOffer>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, offer] of a) {
    const other = b.get(id);
    if (
      other === undefined ||
      other.branch !== offer.branch ||
      other.base !== offer.base ||
      other.ahead !== offer.ahead ||
      other.repo !== offer.repo
    ) {
      return false;
    }
  }
  return true;
}
