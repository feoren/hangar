// The queue behind the settings' pictures of the shapes (ADR 0040, "Shapes"): one picture after the
// other, each in short slices with a pause between, so the dialog answers meanwhile; the last
// ones are kept. Knows neither the painter nor the canvas; tested in brainPictures.test.ts.

/** Work on a picture that hands control back between its steps. */
export type PictureSteps<Picture> = Iterator<undefined, Picture, undefined>;

/** How long one slice of painting may hold the window up, in milliseconds. */
const SLICE = 8;

export interface PictureQueueOptions<Wish, Picture> {
  key: (wish: Wish) => string;
  /** Starts a picture; may load the painter first. */
  start: (wish: Wish) => Promise<PictureSteps<Picture>>;
  /** Pictures kept at most; the one not asked for the longest goes first. */
  limit: number;
  now?: () => number;
  pause?: () => Promise<void>;
}

/** Asks for a picture; `null` when it is no longer wanted or could not be painted. */
export type AskPicture<Wish, Picture> = (
  wish: Wish,
  wanted: () => boolean,
) => Promise<Picture | null>;

export function pictureQueue<Wish, Picture>({
  key,
  start,
  limit,
  now = () => performance.now(),
  pause = () =>
    new Promise((resolve) => {
      setTimeout(resolve, 0);
    }),
}: PictureQueueOptions<Wish, Picture>): AskPicture<Wish, Picture> {
  const kept = new Map<string, Picture>();
  let queue: Promise<unknown> = Promise.resolve();

  const keep = (name: string, picture: Picture) => {
    kept.delete(name);
    kept.set(name, picture);
    for (const oldest of kept.keys()) {
      if (kept.size <= limit) break;
      kept.delete(oldest);
    }
  };

  const paint = async (wish: Wish, wanted: () => boolean): Promise<Picture | null> => {
    if (!wanted()) return null;
    try {
      const steps = await start(wish);
      await pause();
      let begun = now();
      while (wanted()) {
        const step = steps.next();
        if (step.done === true) {
          keep(key(wish), step.value);
          return step.value;
        }
        if (now() - begun < SLICE) continue;
        await pause();
        begun = now();
      }
    } catch {
      // The painter did not load (or failed): the tile keeps its name and stays without a picture;
      // the next time it is shown, it asks again.
    }
    return null;
  };

  return (wish, wanted) => {
    const known = kept.get(key(wish));
    if (known !== undefined) {
      keep(key(wish), known);
      return Promise.resolve(known);
    }
    const picture = queue.then(() => paint(wish, wanted));
    queue = picture;
    return picture;
  };
}
