import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carryOutAnswer } from '../src/cli/answer.mjs';
import { openCheck } from '../src/cli/checks.mjs';
import { CONFIRM_KIND, ConfirmRoutines, macUse, minimalShellEnv, parseMacUserActivity, runShellCommand, sanitizeCommandOutput } from '../src/cli/confirm-routine.mjs';
import { openDecisions, tickDecisionDefaults } from '../src/cli/decisions.mjs';
import { changeSchedule, parseSchedule } from '../src/cli/schedules.mjs';

function home(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-confirm-')));
  mkdirSync(join(root, 'routines', 'daily'), { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeConfirmRoutine(root, patch = {}) {
  const meta = {
    id: 'morning-collector',
    title: 'Morning collector',
    at: '08:00',
    timezone: 'America/Toronto',
    enabled: true,
    harness: 'pi',
    effort: 'medium',
    cwd: root,
    context: [],
    confirm: {
      question: 'Run fincol now?',
      yes: 'Yes, run now',
      no: 'Not today',
      whenPresent: true,
      readyCommand: 'fincol --check',
      runCommand: 'fincol',
    },
    ...patch,
  };
  const file = join(root, 'routines', 'daily', `${meta.id}.md`);
  writeFileSync(file, `---\n${JSON.stringify(meta, null, 2)}\n---\nVerify imported receipts.\n`);
  return parseSchedule(`---\n${JSON.stringify(meta, null, 2)}\n---\nVerify imported receipts.\n`, 'daily', file);
}

const OCCURRENCE = {
  id: 'morning-collector:2026-12-06',
  scheduledAt: '2026-12-06T13:00:00.000Z',
  localDate: '2026-12-06',
};

test('parseSchedule validates confirm metadata and changeSchedule preserves it', t => {
  const root = home(t);
  const schedule = writeConfirmRoutine(root);
  assert.equal(schedule.confirm.question, 'Run fincol now?');
  assert.equal(schedule.confirm.whenPresent, true);

  const updated = changeSchedule(root, 'morning-collector', { at: '07:30' });
  assert.equal(updated.at, '07:30');
  assert.deepEqual(updated.confirm, schedule.confirm);

  const { cadence: _c, path: _p, prompt: _pr, categorySource: _cs, ...meta } = schedule;
  assert.throws(
    () => parseSchedule(`---\n${JSON.stringify({ ...meta, confirm: { question: '' } })}\n---\nBody\n`, 'daily', schedule.path),
    /confirm\.question/,
  );
  assert.throws(
    () => parseSchedule(`---\n${JSON.stringify({ ...meta, confirm: { question: 'Run?', extra: true } })}\n---\nBody\n`, 'daily', schedule.path),
    /unknown confirm setting/,
  );
  assert.throws(
    () => parseSchedule(`---\n${JSON.stringify({ ...meta, confirm: { question: 'Run?', whenPresent: 'yes' } })}\n---\nBody\n`, 'daily', schedule.path),
    /confirm\.whenPresent/,
  );
});

test('parseMacUserActivity requires unlocked console session and recent HID input', () => {
  const unlocked = '"IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes,"kCGSessionLoginDoneKey"=Yes})';
  const locked = '"IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes,"CGSSessionScreenIsLocked"=Yes})';
  const freshHid = '"HIDIdleTime" = 15000000000';
  const staleHid = '"HIDIdleTime" = 300000000000';

  assert.equal(parseMacUserActivity(unlocked, freshHid, 120000), true);
  assert.equal(parseMacUserActivity(unlocked, staleHid, 120000), false);
  assert.equal(parseMacUserActivity(locked, freshHid, 120000), false);
  assert.equal(parseMacUserActivity('', freshHid, 120000), false);
  assert.equal(parseMacUserActivity(unlocked, '', 120000), false);
  assert.deepEqual(macUse(locked, staleHid), { isUnlocked: false, idleMs: 300000 });
  assert.deepEqual(macUse(unlocked, ''), { isUnlocked: true, idleMs: null });
});

test('sanitizeCommandOutput strips ANSI escapes and control bytes', () => {
  const cleaned = sanitizeCommandOutput('\x1b[32mReady\x1b[0m\x07\n\n  Line two  \n');
  assert.equal(cleaned, 'Ready\nLine two');
});

test('runShellCommand and minimalShellEnv strip ambient host secrets and Hobkin tokens', async t => {
  const root = home(t);
  const env = {
    ...process.env,
    ANTHROPIC_API_KEY: 'sk-ant-secret',
    OPENAI_API_KEY: 'sk-openai-secret',
    GH_TOKEN: 'ghp-secret',
    AWS_SECRET_ACCESS_KEY: 'aws-secret',
    HOBKIN_TURN: 'turn-secret',
    HOBKIN_HOME: root,
  };
  const filtered = minimalShellEnv(env);
  for (const leaked of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'HOBKIN_TURN', 'HOBKIN_HOME']) {
    assert.equal(filtered[leaked], undefined);
  }
  assert.equal(filtered.PATH, process.env.PATH);

  const result = await runShellCommand(
    'printf "%s|%s|%s|%s|%s" "${ANTHROPIC_API_KEY:-none}" "${OPENAI_API_KEY:-none}" "${GH_TOKEN:-none}" "${AWS_SECRET_ACCESS_KEY:-none}" "${HOBKIN_TURN:-none}"',
    { cwd: root, timeoutMs: 5000, env },
  );
  assert.equal(result.ok, true);
  assert.equal(result.stdout, 'none|none|none|none|none');
});

test('ConfirmRoutines waits for presence and readiness, files once, and respects Not today', async t => {
  const root = home(t);
  const schedule = writeConfirmRoutine(root);
  let now = Date.parse('2026-12-06T13:05:00Z');
  let active = false;
  let ready = false;
  let probes = 0;
  let refreshes = 0;

  const confirm = new ConfirmRoutines({
    root,
    runner: { startConfirmed: async () => { throw Error('should not start on No'); } },
    now: () => now,
    onChange: () => { refreshes++; },
    isUserActive: () => active,
    readyCooldownMs: 60_000,
    execCommand: async () => {
      probes++;
      return ready
        ? { ok: true, exit: 0, stdout: 'Ready for 2026-12-06: Scotia and Wealthsimple pending.', stderr: '' }
        : { ok: false, exit: 1, stdout: 'Finances server unreachable.', stderr: '' };
    },
  });
  t.after(() => confirm.close());

  // User away: never probes or files.
  confirm.consider(schedule, OCCURRENCE);
  assert.equal(probes, 0);
  assert.deepEqual(openDecisions(root), []);

  // User arrives, but not ready yet: probes once, then honors cooldown.
  active = true;
  confirm.consider(schedule, OCCURRENCE);
  await Promise.allSettled([...confirm.tasks]);
  assert.equal(probes, 1);
  assert.deepEqual(openDecisions(root), []);

  confirm.consider(schedule, OCCURRENCE);
  assert.equal(probes, 1);

  // Cooldown passes and readiness succeeds: files the action item once.
  now += 61_000;
  ready = true;
  confirm.consider(schedule, OCCURRENCE);
  await Promise.allSettled([...confirm.tasks]);
  assert.equal(probes, 2);
  assert.equal(refreshes, 1);

  const open = openDecisions(root);
  assert.equal(open.length, 1);
  assert.equal(open[0].tldr, 'Run fincol now?');
  assert.equal(open[0].answerTo.kind, CONFIRM_KIND);
  assert.deepEqual(open[0].choices, [
    { value: 'no', label: 'Not today' },
    { value: 'yes', label: 'Yes, run now' },
  ]);

  // Never defaults automatically.
  assert.deepEqual(await tickDecisionDefaults(root, now + 86_400_000), []);

  // Calling consider again while open does not probe or duplicate.
  confirm.consider(schedule, OCCURRENCE);
  assert.equal(probes, 2);

  // Answering "no" closes it and prevents re-asking for the same occurrence.
  const declined = await carryOutAnswer(root, open[0].id, {
    value: 'no',
    onConfirmRoutine: (card, picked) => confirm.answer(card, picked),
  }, now);
  assert.equal(declined.ok, true);
  assert.deepEqual(openDecisions(root), []);

  confirm.consider(schedule, OCCURRENCE);
  assert.equal(probes, 2);
  assert.deepEqual(openDecisions(root), []);
});

test('ConfirmRoutines runs runCommand immediately on Yes, records receipt, and starts verification run once', async t => {
  const root = home(t);
  const schedule = writeConfirmRoutine(root);
  let now = Date.parse('2026-12-06T13:30:00Z');
  const calls = [];
  const started = [];

  const confirm = new ConfirmRoutines({
    root,
    runner: {
      startConfirmed: async (sched, occ, opts) => {
        started.push({ id: sched.id, occ, opts });
      },
    },
    now: () => now,
    isUserActive: () => true,
    execCommand: async command => {
      calls.push(command);
      if (command === 'fincol --check') {
        return { ok: true, exit: 0, stdout: 'Ready for 2026-12-06\nPRIVATE', stderr: '' };
      }
      now += 15_000;
      return { ok: true, exit: 0, stdout: 'Collected Scotiabank and Wealthsimple\nhttps://auth.invalid/?state=PRIVATE', stderr: 'PRIVATE' };
    },
  });
  t.after(() => confirm.close());

  confirm.consider(schedule, OCCURRENCE);
  await Promise.allSettled([...confirm.tasks]);
  const [card] = openDecisions(root);
  assert.ok(card);

  const response = await carryOutAnswer(root, card.id, {
    value: 'yes',
    onConfirmRoutine: (decision, value) => confirm.answer(decision, value),
  }, now);
  assert.equal(response.ok, true);
  assert.match(response.message, /Started Morning collector/);

  // A duplicate answer attempt while running does not launch twice.
  const duplicate = confirm.answer(card, 'yes');
  assert.match(duplicate.message, /already running/);

  await Promise.allSettled([...confirm.tasks]);
  assert.deepEqual(calls, ['fincol --check', 'fincol']);
  assert.equal(started.length, 1);
  assert.equal(started[0].id, 'morning-collector');
  assert.equal(started[0].occ.id, OCCURRENCE.id);
  assert.equal(started[0].opts.input.commandExecuted, true);
  assert.equal(started[0].opts.input.exit, 0);
  assert.match(openCheck(root, 'morning-collector').memory.text, /Confirmed by the user: "Run fincol now\?" -> Yes/);
  assert.equal(started[0].opts.input.collection.status, 'missing');
  assert.doesNotMatch(JSON.stringify([card, started, openCheck(root, 'morning-collector').memory]), /PRIVATE|auth\.invalid/);
  assert.match(openCheck(root, 'morning-collector').memory.text, /Collection evidence: missing\. Ledger unverified/);
});
