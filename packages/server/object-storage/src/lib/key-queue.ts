/** Runs the changes to one key one after another in this process. */
export class KeyQueue {
  /** The latest change per key; the next one waits for it. */
  private readonly latest = new Map<string, Promise<void>>();

  /** Runs `change` after every change already queued for the key. */
  run(key: string, change: () => Promise<void>): Promise<void> {
    const previous = this.latest.get(key) ?? Promise.resolve();
    const next = previous.then(change, change);
    this.latest.set(key, next);
    const forget = () => {
      if (this.latest.get(key) === next) this.latest.delete(key);
    };
    next.then(forget, forget);
    return next;
  }

  /** Resolves once the changes queued for the key have finished, however they ended. */
  async settled(key: string): Promise<void> {
    await this.latest.get(key)?.catch(() => undefined);
  }
}
