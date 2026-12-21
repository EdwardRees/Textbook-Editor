// Keeps the editors read-only while something rewrites their files on disk (a git pull and the reload after it).
// Pure (no Tauri/DOM) so it can be unit tested; App.svelte maps `onchange` to `inert` on the editor pane.

export class EditLock {
  private depth = 0;
  constructor(private onchange: (locked: boolean) => void) {}

  get locked(): boolean {
    return this.depth > 0;
  }

  /** Runs `fn` with the editors locked; always unlocks afterwards (resolve, reject or throw). Nests. */
  async run<T>(fn: () => Promise<T> | T): Promise<T> {
    if (this.depth++ === 0) this.onchange(true);
    try {
      return await fn();
    } finally {
      if (--this.depth === 0) this.onchange(false);
    }
  }
}
