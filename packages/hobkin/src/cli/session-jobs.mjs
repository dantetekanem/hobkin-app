import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { presidentialBrief } from './presidential-brief.mjs';
import { readDirections } from './directions.mjs';
import { MESSAGE_MAX, TITLE_MAX } from './hobkins.mjs';
import { MAX_MESSAGE_BYTES } from './runtime.mjs';
import { cutOffReport, endSessionJob, recordSessionEnd } from './session-log.mjs';
import { ENGINE_PIN_HOST_NEEDED, PIN_HOST_NEEDED, SESSION_NAME } from './session.mjs';
import { assertPiEffort, sessionSelection, tierNames } from './tiers.mjs';
import { resumeNote, WAITING } from './run-waits.mjs';
import { SCHEDULES_GONE } from './agent-schedules.mjs';
import { readMemory } from './memory.mjs';
import { keepsMemories, runIndex } from './memories.mjs';
import { runTokenCount } from './usage.mjs';

/**
 * The sessions `hobkin session` asked for, each taken once. Only the name, title, folder, `--wake`, `--keep` and the
 * tier come from the request: the brief and the report are where that command keeps them, and a request that does not
 * hold up is dropped. A kept session is a durable hobkin, which takes none of the `capacity` places jobs share, so it is
 * taken whatever is left of them.
 */
export function takeSessionRequests(root, capacity = Infinity, claudeSessionPins = false, sessionEnginePins = false) {
  const folder = join(root, 'runtime', 'session-requests');
  if (!existsSync(folder)) return [];
  const handoffs = join(root, 'runtime', 'handoffs');
  let places = capacity;
  return readdirSync(folder).filter(file => file.endsWith('.json') || file.endsWith('.pin') || file.endsWith('.keep-pin') || file.endsWith('.effort')).sort().flatMap(file => {
    const keepPin = file.endsWith('.keep-pin');
    const pinned = file.endsWith('.pin');
    const effortFile = file.endsWith('.effort');
    let request = null;
    try {
      request = JSON.parse(readFileSync(join(folder, file), 'utf8'));
    } catch {
      // A request that cannot be read is dropped with the rest of what does not hold up.
    }
    const keep = keepPin || (!pinned && request?.keep === true);
    if (!keep && places-- <= 0) return [];
    rmSync(join(folder, file), { force: true });
    const { name, title, cwd, wake, tier } = request ?? {};
    const brief = join(handoffs, `${name}.md`);
    const expectedExtension = keepPin ? 'keep-pin' : pinned ? 'pin' : effortFile ? 'effort' : 'json';
    if (!SESSION_NAME.test(name ?? '') || file !== `${name}.${expectedExtension}` || typeof title !== 'string' || !isAbsolute(cwd ?? '')
      || !existsSync(cwd) || !statSync(cwd).isDirectory() || !existsSync(brief)) return [];
    const report = join(handoffs, `${name}.report.md`);
    let selection;
    if (keepPin || pinned || request.selection !== undefined) {
      try {
        if (keepPin) {
          if (request.keep !== true || request.machine !== undefined || request.effort !== undefined) throw Error('Invalid local pinned session request.');
          if (!sessionEnginePins) throw Error(ENGINE_PIN_HOST_NEEDED);
          selection = sessionSelection(request.selection);
        } else {
          if (!pinned || request.keep || request.machine !== undefined || request.effort !== undefined) throw Error('Invalid local pinned session request.');
          selection = sessionSelection(request.selection);
          if (selection.engine !== 'claude') {
            if (!sessionEnginePins) throw Error(ENGINE_PIN_HOST_NEEDED);
          } else if (!claudeSessionPins && !sessionEnginePins) {
            throw Error(PIN_HOST_NEEDED);
          }
        }
      } catch (error) {
        writeFileSync(report, error.message, { mode: 0o600 });
        recordSessionEnd({ name, report, outcome: 'failed' });
        return [];
      }
    }
    let effort;
    if (effortFile || request.effort !== undefined) {
      try {
        if (!effortFile || request.selection !== undefined || request.machine !== undefined) throw Error('Invalid local effort override session request.');
        effort = assertPiEffort(request.effort);
      } catch (error) {
        writeFileSync(report, error.message, { mode: 0o600 });
        recordSessionEnd({ name, report, outcome: 'failed', ...(typeof request.effort === 'string' ? { requestedEffort: request.effort } : {}), effectiveEffort: null });
        return [];
      }
    }
    return [{
      name, title: title.slice(0, 200) || name, cwd, brief, report, wake: wake === true,
      ...(selection ? { selection } : {}),
      ...(effort ? { effort } : {}),
      ...(request.fromSidebar === true ? { fromSidebar: true } : {}),
      ...(keep ? { keep } : {}), ...(tierNames.includes(tier) ? { tier } : {}),
      ...(SESSION_NAME.test(request.replaces ?? '') ? { replaces: request.replaces } : {}),
    }];
  });
}

/**
 * A kept session (`hobkin session --keep`) starts as a durable hobkin, through the start the window uses, on the tier
 * its work was given (following any host-configured Antigravity / Claude Code tier override) or on its explicit
 * `--engine` pin. Its brief is its first message, or a line that points at the brief when it is longer than a message
 * may be, as a job's is. One that cannot start, as when there are already as many hobkins as may be or the routed
 * external CLI is missing, ends as a session that started and failed does: its report says why, and Chat and the main
 * agent hear of it.
 */
export async function startKeptSession({ root, hobkins, tier, effort, resolveKeptEngine = null }, session) {
  const { title, cwd, brief, report, selection } = session;
  try {
    const resolved = resolveKeptEngine
      ? await resolveKeptEngine({ tier, effort, selection })
      : selection
        ? {
            engine: {
              kind: selection.engine,
              ...(selection.model === undefined ? {} : { model: selection.model }),
              ...(selection.effort === undefined ? {} : { effort: selection.effort }),
            },
          }
        : { engine: { kind: 'tier', tier, ...(effort === undefined ? {} : { effort }) } };
    const whole = readFileSync(brief, 'utf8');
    const fits = whole.length <= MESSAGE_MAX && Buffer.byteLength(whole) <= MAX_MESSAGE_BYTES;
    const started = await hobkins.start({
      text: fits ? whole : `Read ${brief} and follow it.`,
      cwd,
      engine: resolved.engine,
      title: title.slice(0, TITLE_MAX),
    });
    // One of the tier's models by name, or a tier the settings send elsewhere: the row still says which tier the work was given.
    const selectedTier = resolved.selectedTier ?? (selection ? session.tier : undefined);
    if (selectedTier && started?.id && typeof hobkins.change === 'function') {
      try {
        await hobkins.change(records => {
          const saved = records[started.id]?.engine;
          if (saved?.kind === 'claude' || saved?.kind === 'antigravity') saved.tier = selectedTier;
        });
      } catch {
        // The durable hobkin already started on the routed engine; missing tier metadata is non-fatal.
      }
    }
    return started;
  } catch (error) {
    mkdirSync(join(root, 'runtime', 'handoffs'), { recursive: true, mode: 0o700 });
    writeFileSync(report, `It could not start as a durable hobkin. ${error.message}`, { mode: 0o600 });
    recordSessionEnd({ ...session, outcome: 'failed', ...(effort === undefined ? {} : { requestedEffort: effort, effectiveEffort: null }) });
    return null;
  }
}

/**
 * One start of a session's run, the first or, for a run that waited before 072-jobs-live-until-done, one after its wait:
 * its Pi on the run's own session file, with its messages and activity. It lives until its agent says it is done with
 * `hobkin_done`, or until it is stopped. `prompt` is read as the start is admitted. A run that ends waiting has not
 * ended, so its end is left to the start that finishes it or to the user's Stop, and a start after a wait that was not
 * admitted, because the run had already ended, leaves the end to whoever ended it.
 */
function runSessionJob({ root, runner, choices }, request, session, { prompt, waits, resume = false }) {
  const inbox = Promise.withResolvers();
  inbox.promise.catch(() => {});
  runner.inboxes.set(request.id, inbox);
  let admitted = false;
  const { work } = runner.startTracked(request, async signal => {
    mkdirSync(join(root, 'jobs'), { recursive: true, mode: 0o700 });
    const run = await runner.runHarness({
      id: request.harnessId,
      env: { HOBKIN_CANVAS_RUN: request.id },
      harness: request.harness,
      cwd: request.cwd,
      model: request.model,
      effort: request.effort,
      ...(request.effortOverride ? { effortOverride: request.effortOverride } : {}),
      ...(request.tier ? { tier: request.tier } : {}),
      prompt: prompt(),
      sessionFile: join(root, 'jobs', `${request.harnessId}.jsonl`),
      ...(waits === undefined ? {} : { waits }),
      // Its turn ending does not end it (072-jobs-live-until-done).
      untilDone: true,
      ...(session.fromSidebar ? { humanFacingWriting: presidentialBrief() } : {}),
      // Its agent keeps schedules for itself, and they start a turn on its process (056-agent-schedules).
      schedules: true,
      // It reads hobkin's shared memories and suggests one (057-shared-memory).
      ...(keepsMemories(root) ? { memories: 'run' } : {}),
      signal,
    }, {
      onEvent: event => runner.onActivity(request.id, event),
      onReady: send => inbox.resolve(send),
      // A job that lives until its agent says it is done sits idle between turns (072-jobs-live-until-done).
      onIdle: said => runner.jobIdle(request, said),
      onWoken: () => runner.jobWoken(request.id),
    });
    // hobkin closing stops every job, and one it stopped says so in its report (072-jobs-live-until-done).
    const cutOff = runner.stopped && run?.status === 'interrupted';
    return cutOff ? { ...run, text: cutOffReport(run.text) } : run;
  }, () => { admitted = true; }, { resume });

  return work.then(run => {
    if (run?.status === WAITING || (resume && !admitted)) return;
    choices?.ended(session, run, runTokenCount(run ?? {}) ?? null);
    endSessionJob(root, session, run);
  });
}

/**
 * Runs a session as one of the runner's background jobs, the way Work runs: it shows as a running run with its live
 * activity and agents, `message_check` reaches it by its schedule, and `kill` stops it. It lives until its agent calls
 * `hobkin_done` (072-jobs-live-until-done). When it ends, the session log hears of it, so `--wake` gives the main agent
 * its turn with the report. The run keeps the tier it was given beside the model and effort that tier meant then, so a
 * later change of the tier does not rewrite what ran. Its request carries the user's directions, as a check's and a work
 * run's do, read when it starts. Its record keeps what its end needs (`session`). Its agent is not offered
 * `hobkin_wait`: the user had run waits removed on 2026-11-24.
 */
export function startSessionJob({ root, runner, model, effort, tier, choices }, session) {
  const { name, title, cwd, brief, report, wake } = session;
  const request = {
    id: `session:${name}`,
    kind: 'background',
    scheduleId: `session.${name}`,
    title,
    // The pin is launch intent, not a model or effort observed by the native adapter.
    ...(session.selection?.engine === 'pi' ? { harness: 'pi', model: session.selection.model, effort: session.selection.effort }
      : session.selection ? { harness: session.selection.engine } : {
      harness: 'pi',
      model,
      effort,
      ...(effort !== undefined ? { requestedEffort: effort, effectiveEffort: null } : {}),
      ...(session.effort ? { effortOverride: session.effort } : {}),
    }),
    ...(tier ? { tier } : {}),
    cwd,
    harnessId: randomUUID(),
    session: {
      name, title, cwd, brief, report, wake,
      ...(session.selection ? { selection: session.selection } : {}),
      ...(session.effort ? { effort: session.effort } : {}),
      ...(session.fromSidebar ? { fromSidebar: true } : {}),
    },
  };
  // The right-now list and the index of shared memories, as a routine's request carries them, when there are any (057-shared-memory).
  const prompt = () => {
    let memory = [];
    try {
      memory = readMemory(root);
    } catch {
      // A list that cannot be read costs the run that list, never its start.
    }
    const memories = runIndex(root, 'hobkin_recall');
    // The tier says whether it may fix what it found before it reports (session-job.md, 075 S18).
    return JSON.stringify({ task: `Read ${brief} and follow it.`, ...(tier ? { tier } : {}), directions: readDirections(root),
      ...(memory.length ? { memory } : {}), ...(memories ? { memories } : {}) });
  };
  choices?.started({ ...session, tier });
  return runSessionJob({ root, runner, choices }, request, session, { prompt });
}

/**
 * Starts again a session's run that waited and whose time has come (053-run-waits): the same run, harness and session
 * file, on the model and effort it last had, told its note and how long it has been. Its record keeps what the
 * session's end needs (`session`). A run its schedules woke is told what they found instead (`woken`, read as the
 * start is admitted), and one that waited on schedules that all ended without a word is told so (056-agent-schedules).
 */
export function resumeSessionJob({ root, runner, now }, run, woken) {
  const { id, kind, scheduleId, title, model, effort, requestedEffort, effortOverride, tier, cwd, harnessId, session, wait } = run;
  const request = {
    id, kind, scheduleId, title,
    harness: session.selection ? session.selection.engine : 'pi',
    model,
    effort,
    ...(requestedEffort !== undefined ? { requestedEffort } : {}),
    ...(effortOverride ? { effortOverride } : {}),
    ...(tier ? { tier } : {}),
    cwd, harnessId, session,
  };
  return runSessionJob({ root, runner }, request, session, {
    prompt: () => woken?.() ?? (wait.schedules ? SCHEDULES_GONE : resumeNote(wait, now)),
    waits: wait.waits,
    resume: true,
  });
}
