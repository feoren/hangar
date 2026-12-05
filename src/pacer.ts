// Runs a task at most once per interval. The docked minimap of the second brain draws 10 frames a
// second; a splitter drag resizes it on every frame, and each resize clears the canvas and draws
// it anew, so its resizes keep the same pace.

/**
 * Leading and trailing throttle: the first `call` runs the task at once, calls within the interval
 * after it run it once more at the interval's end. The task reads the newest state itself, so a
 * burst of calls ends on it. `cancel` is only for teardown.
 */
export class Pacer {
  private timer: ReturnType<typeof setTimeout> | undefined = undefined;
  private last = -Infinity;

  constructor(
    private readonly task: () => void,
    private readonly intervalMs: number,
  ) {}

  call(): void {
    if (this.timer !== undefined) return;
    const wait = this.last + this.intervalMs - Date.now();
    if (wait <= 0) {
      this.run();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.run();
    }, wait);
  }

  cancel(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private run(): void {
    this.last = Date.now();
    this.task();
  }
}
