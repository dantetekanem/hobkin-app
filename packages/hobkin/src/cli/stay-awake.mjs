import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isLive } from './agent-schedules.mjs';
import { readAgentSchedules } from './agent-schedule-runner.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { loadSchedules } from './schedules.mjs';

/**
 * A Mac that sleeps misses its checks, so it stays awake while this process holds it. `-w` ends it when Hobkin ends,
 * however that happens. There is no `-d`, so the display still dims and sleeps as usual.
 * Returns a release function to stop holding the Mac awake early when idle.
 */
export function stayAwake({ platform = process.platform, pid = process.pid, run = spawn } = {}) {
  if (platform !== 'darwin') return () => {};

  const child = run('caffeinate', ['-i', '-s', '-w', String(pid)], { stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      child.kill?.();
    } catch {
      // Gone already.
    }
  };
}

/**
 * Holds the Mac awake until the answer is called: a Ludicrous run holds it while it builds and lets go at Stop or done (076). `-w` lets go
 * too when Hobkin ends, however that happens.
 */
export function holdAwake({ platform = process.platform, pid = process.pid, run = spawn } = {}) {
  if (platform !== 'darwin') return () => {};

  const child = run('caffeinate', ['-i', '-w', String(pid)], { stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return () => {
    try {
      child.kill();
    } catch {
      // Gone already.
    }
  };
}

/**
 * True when this home actually needs the Mac kept awake: explicit `HOBKIN_STAY_AWAKE=1`, any enabled routine,
 * any live agent schedule, or Work mode currently enabled. A fresh idle Mac returns false so it can sleep normally.
 */
export function hasAwakeWork(root, { env = process.env } = {}) {
  if (env?.HOBKIN_STAY_AWAKE === '0') return false;
  if (env?.HOBKIN_STAY_AWAKE === '1') return true;
  if (!root) return false;
  const dataRoot = resolveDataRoot(root);
  try {
    if (loadSchedules(dataRoot).schedules.some(schedule => schedule.enabled)) return true;
  } catch {
    // Missing or unreadable routines folder.
  }
  try {
    if (readAgentSchedules(dataRoot).schedules.some(schedule => isLive(schedule) && schedule.state !== 'paused')) return true;
  } catch {
    // Missing or unreadable agent-schedules store.
  }
  try {
    const mode = JSON.parse(readFileSync(join(dataRoot, 'work', 'mode.json'), 'utf8'));
    if (mode?.enabled === true) return true;
  } catch {
    // Work mode not configured yet.
  }
  return false;
}

const DEFAULT_POLL_MS = 30_000;

/**
 * Dynamically acquires `caffeinate -i -s` only while `shouldKeepAwake()` is true and releases it when idle so
 * a MacBook with zero enabled routines and zero active jobs sleeps normally.
 */
export function manageStayAwake({
  shouldKeepAwake,
  platform = process.platform,
  pid = process.pid,
  run = spawn,
  pollMs = DEFAULT_POLL_MS,
} = {}) {
  let release = null;
  let stopped = false;

  const sync = () => {
    if (stopped) return false;
    const want = Boolean(shouldKeepAwake?.());
    if (want && !release) {
      release = stayAwake({ platform, pid, run });
    } else if (!want && release) {
      const done = release;
      release = null;
      done();
    }
    return release !== null;
  };

  sync();
  const timer = pollMs > 0 ? setInterval(sync, pollMs) : null;
  timer?.unref?.();

  const stop = () => {
    stopped = true;
    if (timer) clearInterval(timer);
    if (release) {
      const done = release;
      release = null;
      done();
    }
  };

  return { sync, stop, isHolding: () => release !== null };
}
