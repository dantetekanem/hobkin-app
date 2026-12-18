import { watch } from 'node:fs';
import { join } from 'node:path';

const FOLDERS = ['work', 'proofs'];

/**
 * Only the background view when Work is off and no Work job is left. The runner still keeps its own time.
 * A change wakes the next tick; the deadline catches missed notifications. Keep no evidence or plans here.
 */
export class IdleWorkRefresh {
  constructor(root, { watch: listen = watch, random = Math.random } = {}) {
    this.root = root;
    this.listen = listen;
    this.random = random;
    this.watchers = new Map();
    this.last = null;
    this.closed = false;
  }

  follow(folder) {
    if (this.watchers.has(folder)) return;
    let watcher;
    try {
      watcher = this.listen(join(this.root, folder), { recursive: true }, (_event, name) => {
        if (this.watchers.get(folder) !== watcher) return;
        // Work reads finished results. Live progress belongs to the Proofs view.
        if (folder === 'proofs' && /(?:^|[/\\])(?:events\.jsonl|pid|result\.json\.\d+\.tmp)$/.test(name ?? '')) return;
        this.last = null;
      });
    } catch {
      // The folder may not exist yet. Try again on the shorter fallback schedule.
      return;
    }
    this.watchers.set(folder, watcher);
    watcher.on('error', () => {
      if (this.watchers.get(folder) === watcher) this.reset(folder);
    });
    watcher.unref();
  }

  reset(folder) {
    this.last = null;
    const watcher = this.watchers.get(folder);
    this.watchers.delete(folder);
    watcher?.close();
  }

  read(now, key, look) {
    if (this.closed) return Infinity;
    const last = this.last;
    if (last && last.key === key && now >= last.at && now < last.due) return last.offerAt;
    this.last = null;
    if (key === null) return look(); // Active work never waits for an idle deadline.
    for (const folder of FOLDERS) this.follow(folder);
    const offerAt = look();
    // Draw once, after success. Drawing again on every tick could postpone a missed change indefinitely.
    const [min, max] = this.watchers.size === FOLDERS.length ? [15, 45] : [5, 10];
    const seconds = min + Math.floor(this.random() * (max - min + 1));
    this.last = { key, offerAt, at: now, due: now + 1000 * seconds };
    return offerAt;
  }

  close() {
    this.closed = true;
    for (const folder of FOLDERS) this.reset(folder);
  }
}
