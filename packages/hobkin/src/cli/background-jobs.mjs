/**
 * A queue of signals, not a store of commands. Producers commit the data first. A job reads the current
 * data, so a burst only needs its earliest deadline and newest hint. Never put individual messages here.
 * The fixed registry bounds memory by job kinds, not projects, files or events. Registration order breaks
 * deadline ties; an older job always comes first. Independent jobs can run while one waits for I/O.
 */
export class BackgroundJobs {
  #waiting = new Map();
  #active = new Map();
  #alarm = null;
  #closed = false;

  constructor(handlers, { limit = 2, now = () => performance.now(), onError = () => {} } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid background job limit');
    this.handlers = new Map(Object.entries(handlers));
    this.limit = limit;
    this.now = now;
    this.onError = onError;
  }

  pending(key) { return this.#waiting.has(key); }
  running(key) { return this.#active.get(key); }

  push(key, delay = 0, value = null) {
    if (this.#closed) return;
    this.#put(key, this.now() + Math.max(0, delay), value, false);
    this.#arm();
  }

  /** Take a pending signal now. If its reader is already busy, await one new read after it finishes. */
  runNow(key, value = null) {
    if (this.#closed) return Promise.reject(Error('Background jobs closed'));
    const now = this.now();
    const job = this.#put(key, now, value, true);
    this.#drain(now);
    return job.promise;
  }

  #put(key, at, value, direct) {
    if (!this.handlers.has(key)) throw Error(`Unknown background job: ${key}`);
    const pending = this.#waiting.get(key);
    if (pending) {
      pending.at = Math.min(pending.at, at);
      if (direct || !pending.direct) pending.value = value;
      pending.direct ||= direct;
      return pending;
    }
    const job = { key, at, value, direct, ...Promise.withResolvers() };
    job.promise.catch(error => {
      if (!job.direct && !this.#closed) this.onError(key, error);
    });
    this.#waiting.set(key, job);
    return job;
  }

  #next() {
    if (this.#active.size >= this.limit) return null;
    let first = null;
    for (const key of this.handlers.keys()) {
      const job = this.#waiting.get(key);
      if (job && !this.#active.has(key) && (!first || job.at < first.at)) first = job;
    }
    return first;
  }

  #arm() {
    const next = this.#next();
    if (next?.at === this.#alarm?.at) return;
    if (this.#alarm) clearTimeout(this.#alarm.timer);
    this.#alarm = null;
    if (!next) return;
    const { at } = next;
    const timer = setTimeout(() => {
      if (this.#alarm?.timer !== timer) return;
      this.#alarm = null;
      this.#drain(Math.max(at, this.now()));
    }, Math.max(0, Math.ceil(at - this.now())));
    timer.unref();
    this.#alarm = { at, timer };
  }

  #drain(now) {
    for (let job = this.#next(); job && job.at <= now; job = this.#next()) void this.#start(job);
    this.#arm();
  }

  async #start(job) {
    this.#waiting.delete(job.key);
    this.#active.set(job.key, job.promise);
    try {
      job.resolve(await this.handlers.get(job.key)(job.value));
    } catch (error) {
      job.reject(error);
    } finally {
      this.#active.delete(job.key);
      this.#arm();
    }
  }

  /** A stronger publish can cover a queued signal, never a direct caller or work in flight. */
  cancel(key) {
    const job = this.#waiting.get(key);
    if (!job || job.direct) return;
    this.#waiting.delete(key);
    job.resolve();
    this.#arm();
  }

  close() {
    this.#closed = true;
    for (const job of this.#waiting.values()) job.reject(Error('Background jobs closed'));
    this.#waiting.clear();
    this.#arm();
    return Promise.allSettled(this.#active.values());
  }
}
