import { execFileSync, spawn } from 'node:child_process';
import { noteForCheck } from './checks.mjs';
import { fincolCapture, isFincol } from './fincol-receipt.mjs';
import { fileDecision, latestAnswer, openDecisions } from './decisions.mjs';
import { isPresent, PRESENT_MS } from './pending.mjs';
import { loadSchedules } from './schedules.mjs';

export const CONFIRM_KIND = 'confirm-routine';
const READY_TIMEOUT_MS = 15_000;
const RUN_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_READY_COOLDOWN_MS = 5 * 60_000;
const MAC_ACTIVITY_CACHE_MS = 30_000;
const ANSI_ESCAPE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

export const confirmKey = (scheduleId, occurrenceId) => `${CONFIRM_KIND}:${scheduleId}:${occurrenceId}`;

/** Sanitizes command output before showing it in a card or check note. */
export function sanitizeCommandOutput(text, { maxLines = 12, maxChars = 1200 } = {}) {
  const lines = String(text ?? '')
    .replace(ANSI_ESCAPE, '')
    .replace(CONTROLS, '')
    .split(/\r?\n/)
    .map(line => /(?:https?|op):\/\/|\b(?:authorization|bearer|cookie|set-cookie)\b|(?:pass(?:word|wd)?|secret|token|api[_-]?key|session|credential|signature|otp|code)["']?\s*[:=]/i.test(line) ? '[redacted]' : line.trim())
    .filter(Boolean)
    .slice(0, maxLines);
  const joined = lines.join('\n');
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
}

const isMacConsoleUnlocked = consoleText => {
  const text = String(consoleText ?? '');
  return /"kCGSSessionOnConsoleKey"\s*=\s*Yes\b/.test(text) && !/"CGSSessionScreenIsLocked"\s*=\s*Yes\b/.test(text);
};

/**
 * Pure parser for macOS `ioreg -n Root -d1` (console/screen-lock state) and `ioreg -c IOHIDSystem` (HID idle time):
 * whether the session is on console and unlocked, and the milliseconds since its last input, null when it does not say.
 */
export function macUse(consoleText, hidText) {
  const idleMs = Number(String(hidText ?? '').match(/"HIDIdleTime"\s*=\s*(\d+)/)?.[1]) / 1e6;
  return { isUnlocked: isMacConsoleUnlocked(consoleText), idleMs: Number.isFinite(idleMs) ? idleMs : null };
}

/** True only when the session is on console, unlocked, and had input within `idleLimitMs`. */
export function parseMacUserActivity(consoleText, hidText, idleLimitMs = PRESENT_MS) {
  const { isUnlocked, idleMs } = macUse(consoleText, hidText);
  return isUnlocked && idleMs !== null && idleMs < idleLimitMs;
}

function createMacActivityProbe() {
  let checkedAt = -Infinity;
  let lastActive = false;
  return now => {
    if (process.platform !== 'darwin') return false;
    if (now - checkedAt < MAC_ACTIVITY_CACHE_MS) return lastActive;
    checkedAt = now;
    try {
      const consoleText = execFileSync('/usr/sbin/ioreg', ['-n', 'Root', '-d1'], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (!isMacConsoleUnlocked(consoleText)) {
        lastActive = false;
        return lastActive;
      }
      const hidText = execFileSync('/usr/sbin/ioreg', ['-c', 'IOHIDSystem'], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      lastActive = parseMacUserActivity(consoleText, hidText, PRESENT_MS);
    } catch {
      lastActive = false;
    }
    return lastActive;
  };
}

export function createUserActivityCheck() {
  const probeMac = createMacActivityProbe();
  return ({ presence, now }) => {
    if (presence && isPresent(presence, now)) return true;
    return probeMac(now);
  };
}

const SHELL_ENV_ALLOWLIST = ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TERM'];

/** Builds an explicit minimal environment allowlist so routine confirmation commands never inherit host secrets. */
export function minimalShellEnv(env = process.env) {
  const allowed = {};
  for (const key of SHELL_ENV_ALLOWLIST) {
    if (typeof env?.[key] === 'string') allowed[key] = env[key];
  }
  return allowed;
}

/** Runs one shell command in `cwd` with a bounded timeout and combined sanitized output capture. */
export function runShellCommand(command, { cwd, timeoutMs, signal, onStdout, env = process.env } = {}) {
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const child = spawn('/bin/sh', ['-c', command], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: minimalShellEnv(env),
    });
    const append = (current, chunk) => current.length < 16384 ? current + chunk.toString('utf8').slice(0, 16384 - current.length) : current;
    child.stdout?.on('data', chunk => {
      if (onStdout) onStdout(chunk);
      else stdout = append(stdout, chunk);
    });
    child.stderr?.on('data', chunk => { if (!onStdout) stderr = append(stderr, chunk); });
    const onAbort = () => {
      try { child.kill('SIGTERM'); } catch {}
      finish({ ok: false, exit: 1, stdout, stderr, aborted: true });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      finish({ ok: false, exit: 124, stdout, stderr, timedOut: true });
    }, timeoutMs);
    timer.unref?.();
    child.on('error', error => finish({ ok: false, exit: 1, stdout, stderr: `${stderr}\n${error.message}`.trim() }));
    child.on('close', (code, sig) => finish({ ok: code === 0, exit: code ?? (sig ? 1 : 0), stdout, stderr }));
  });
}

function decisionFor(schedule, occurrence, readySummary) {
  const { confirm } = schedule;
  const detail = readySummary ? `${confirm.question}\n${readySummary}` : confirm.question;
  return {
    key: confirmKey(schedule.id, occurrence.id),
    from: schedule.title,
    tldr: confirm.question,
    question: detail,
    choices: [
      { value: 'no', label: confirm.no ?? 'Not today' },
      { value: 'yes', label: confirm.yes ?? 'Yes' },
    ],
    recommended: 'yes',
    why: confirm.runCommand
      ? 'Confirming runs it now while you are at your computer.'
      : 'Waiting for your go-ahead before running.',
    answerTo: {
      kind: CONFIRM_KIND,
      id: schedule.id,
      occurrenceId: occurrence.id,
      scheduledAt: occurrence.scheduledAt,
      localDate: occurrence.localDate,
    },
  };
}

function executionNote(schedule, commandResult) {
  const { startedAt, finishedAt, output: summary, collection } = commandResult;
  const status = commandResult.timedOut
    ? 'timed out (exit 124)'
    : `exited ${commandResult.exit}`;
  return [
    `Confirmed by the user: "${schedule.confirm.question}" -> Yes.`,
    `The configured command already ran (${startedAt} to ${finishedAt}) and ${status}. Do not invoke the collection command again for this run; proceed directly to verification and reporting.`,
    ...(summary ? ['Sanitized command output:', summary] : ['Sanitized command output: (none)']),
    ...(collection ? [JSON.stringify(collection)] : []),
  ].join('\n');
}

/**
 * Presence- and readiness-gated confirmation flow for routines with `confirm` metadata.
 * Files one Action Item per due occurrence once the user is active and `readyCommand` passes;
 * when the user clicks Yes, launches `runCommand` immediately (for interactive steps like Touch ID)
 * and then starts the routine's Pi verification pass.
 */
export class ConfirmRoutines {
  constructor({
    root,
    runner,
    presence = null,
    now = () => Date.now(),
    onChange = () => {},
    isUserActive = createUserActivityCheck(),
    execCommand = runShellCommand,
    readyCooldownMs = DEFAULT_READY_COOLDOWN_MS,
  }) {
    Object.assign(this, { root, runner, presence, now, onChange, isUserActive, execCommand, readyCooldownMs });
    this.probing = new Set();
    this.notReadyAt = new Map();
    this.running = new Set();
    this.tasks = new Set();
    this.abortController = new AbortController();
  }

  consider(schedule, occurrence) {
    if (!schedule?.confirm || !occurrence?.id) return;
    if (this.probing.has(occurrence.id) || this.running.has(schedule.id)) return;

    const key = confirmKey(schedule.id, occurrence.id);
    if (openDecisions(this.root).some(card => card.key === key)) return;
    if (latestAnswer(this.root, key)) return;

    const currentNow = this.now();
    if (schedule.confirm.whenPresent !== false && !this.isUserActive({ presence: this.presence?.(), now: currentNow })) {
      return;
    }

    const lastFailed = this.notReadyAt.get(occurrence.id);
    if (lastFailed !== undefined && currentNow - lastFailed < this.readyCooldownMs) return;

    if (!schedule.confirm.readyCommand) {
      fileDecision(this.root, decisionFor(schedule, occurrence, ''), currentNow);
      this.onChange();
      return;
    }

    this.probing.add(occurrence.id);
    const task = (async () => {
      try {
        const result = await this.execCommand(schedule.confirm.readyCommand, {
          cwd: schedule.cwd,
          timeoutMs: READY_TIMEOUT_MS,
          signal: this.abortController.signal,
        });
        if (this.abortController.signal.aborted) return;
        if (!result.ok) {
          this.notReadyAt.set(occurrence.id, this.now());
          return;
        }
        this.notReadyAt.delete(occurrence.id);
        // Re-check before filing so a concurrent answer or filing is never duplicated.
        if (openDecisions(this.root).some(card => card.key === key) || latestAnswer(this.root, key)) return;
        const summary = isFincol(schedule) ? 'Ready. Complete Touch ID and any bank prompts after confirming.'
          : sanitizeCommandOutput(result.stdout, { maxLines: 2, maxChars: 240 });
        fileDecision(this.root, decisionFor(schedule, occurrence, summary), this.now());
        this.onChange();
      } catch {
        this.notReadyAt.set(occurrence.id, this.now());
      } finally {
        this.probing.delete(occurrence.id);
      }
    })();
    this.track(task);
  }

  answer(decision, value) {
    const answerTo = decision?.answerTo;
    if (answerTo?.kind !== CONFIRM_KIND) throw Error('Not a confirmation routine decision.');
    if (value !== 'yes') {
      return { ok: true, message: `Skipped ${decision.from} for today.` };
    }
    const schedule = loadSchedules(this.root).schedules.find(item => item.id === answerTo.id && item.cadence !== 'compatibility');
    if (!schedule) throw Error(`Routine ${answerTo.id} is no longer available.`);
    if (this.running.has(schedule.id)) {
      return { ok: true, message: `${schedule.title} is already running.` };
    }

    const occurrence = {
      id: answerTo.occurrenceId,
      scheduledAt: answerTo.scheduledAt,
      localDate: answerTo.localDate,
    };
    this.running.add(schedule.id);
    const task = this.launchApproved(schedule, occurrence).finally(() => {
      this.running.delete(schedule.id);
    });
    this.track(task);
    return {
      ok: true,
      message: schedule.confirm?.runCommand
        ? `Started ${schedule.title}. Complete any system prompt (such as Touch ID) to continue.`
        : `Started ${schedule.title}.`,
    };
  }

  async launchApproved(schedule, occurrence) {
    let commandReceipt = null;
    if (schedule.confirm?.runCommand) {
      const capture = isFincol(schedule) ? fincolCapture() : null;
      const startedAt = new Date(this.now()).toISOString();
      const result = await this.execCommand(schedule.confirm.runCommand, {
        ...(capture ? { onStdout: capture.push } : {}),
        cwd: schedule.cwd,
        timeoutMs: RUN_TIMEOUT_MS,
        signal: this.abortController.signal,
      });
      const finishedAt = new Date(this.now()).toISOString();
      if (this.abortController.signal.aborted) return;
      commandReceipt = {
        confirmedByUser: true, commandExecuted: true, exit: result.exit,
        timedOut: Boolean(result.timedOut), startedAt, finishedAt,
      };
      if (capture) {
        // Non-streaming executors can also return a complete stdout string.
        if (result.stdout) capture.push(result.stdout);
        const collection = capture.finish(commandReceipt);
        commandReceipt.collection = collection;
        commandReceipt.output = `Collection evidence: ${collection.status}. Ledger unverified. Verify every upload and exact user-scoped membership separately. ` +
          'Skipped providers need prior same-day server proof. A response is not proof of ownership or persistence. For retained responseMembers, check the private numeric sets in tmp/fincol-receipts/<requestId>.json in Finances against the server. Never print member IDs.';
      } else {
        commandReceipt.ok = result.ok;
        commandReceipt.output = sanitizeCommandOutput(`${result.stdout ?? ''}\n${result.stderr ?? ''}`, { maxLines: 20, maxChars: 2000 });
      }
      noteForCheck(this.root, schedule.id, executionNote(schedule, commandReceipt));
    }
    if (this.abortController.signal.aborted) return;
    try {
      await this.runner.startConfirmed(schedule, occurrence, commandReceipt ? { input: commandReceipt } : {});
    } catch {
      // Runner surfaces its own schedule/start errors; keep detached launch rejection-free.
    } finally {
      this.onChange();
    }
  }

  track(promise) {
    const tracked = promise.catch(() => {}).finally(() => {
      this.tasks.delete(tracked);
    });
    this.tasks.add(tracked);
  }

  async close() {
    this.abortController.abort();
    await Promise.allSettled([...this.tasks]);
  }
}
