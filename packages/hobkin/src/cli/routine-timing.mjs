import { scheduleDefinition } from './checks.mjs';
import { stampEvents } from './annual.mjs';
import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { formatSchedule, loadSchedules, parseSchedule, scheduleTimes } from './schedules.mjs';
import { nextOccurrence } from './runner.mjs';
import { assertRuntimeAdmission } from './migration/admission.mjs';
import { readRoutineInventory } from './routine-reader-store.mjs';

export { guardedTimingChange } from './schedules.mjs';
export const routineTimingAction = action => ['times', 'events'].includes(action);
export const ROUTINE_TIMING_HELP = 'routines times ID [--at HH:mm ... | --from HH:mm --to HH:mm --spacing MIN] [--expected-definition HASH --save | --discard] [--json] | routines events ID [--at HH:mm] [--event ID NAME MM-DD DAYS | --remove ID ...] [--expected-definition HASH --save | --discard] [--json]';
const exactId = /^[a-z0-9][a-z0-9._-]{0,79}$/;

/** A draft is reconstructed from the exact original version and explicit options; no draft files are needed. */
export function parseRoutineTiming(args) {
  const [action, id, ...rest] = args;
  const usage = detail => Error(`${detail ? `${detail}\n` : ''}Usage: hobkin ${ROUTINE_TIMING_HELP}`);
  if (!routineTimingAction(action) || !exactId.test(id ?? '')) throw usage('Provide an exact native routine ID.');
  const flags = new Set();
  const edits = new Map();
  const times = [];
  const window = {};
  let expectedDefinition;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const take = () => {
      const value = rest[++i];
      if (!value || value.startsWith('--')) throw usage(`Missing value for ${flag}.`);
      return value;
    };
    if (flag !== '--at' && flag !== '--event' && flag !== '--remove' && flags.has(flag)) throw usage(`Duplicate ${flag}.`);
    flags.add(flag);
    if (['--save', '--discard', '--json'].includes(flag)) continue;
    if (flag === '--expected-definition') {
      expectedDefinition = take();
      if (!/^[a-f0-9]{64}$/.test(expectedDefinition)) throw usage('Use the exact definition hash shown by the draft.');
    } else if (flag === '--at') times.push(take());
    else if (action === 'times' && ['--from', '--to', '--spacing'].includes(flag)) {
      const value = take();
      if (flag === '--spacing') {
        if (!/^\d+$/.test(value)) throw usage('Spacing must be whole minutes.');
        window.everyMinutes = Number(value);
      } else window[flag === '--from' ? 'start' : 'end'] = value;
    } else if (action === 'events' && ['--event', '--remove'].includes(flag)) {
      const eventId = take();
      if (!exactId.test(eventId) || edits.has(eventId)) throw usage('Each occasion edit needs a distinct exact ID.');
      if (flag === '--remove') edits.set(eventId, null);
      else {
        const label = take(), date = take(), notice = take();
        if (!/^\d+$/.test(notice)) throw usage('Notice must be whole days.');
        edits.set(eventId, { id: eventId, label, date, daysBefore: Number(notice) });
      }
    } else throw usage();
  }
  const save = flags.has('--save'), discard = flags.has('--discard');
  const hasWindow = Object.keys(window).length > 0;
  const hasChanges = times.length > 0 || hasWindow || edits.size > 0;
  if (save && (discard || !expectedDefinition || !hasChanges)) throw usage('Save requires an original definition hash and an edit, not discard.');
  if (hasWindow && times.length) throw usage('Choose explicit times or a window, not both.');
  if (action === 'events' && times.length > 1) throw usage('Annual occasions use one local time.');
  const timing = hasWindow ? { window } : times.length ? { at: times.length === 1 ? times[0] : times } : {};
  if (hasWindow || times.length) scheduleTimes(timing);
  return { action, id, timing, edits, expectedDefinition, save, discard, json: flags.has('--json') };
}

const fields = schedule => ({ at: schedule.at, window: schedule.window, ...(schedule.cadence === 'annual' ? { events: schedule.events.map(({ scheduledSince, ...row }) => row) } : {}) });
function project(schedule, parsed, now) {
  let draft = { ...schedule, ...parsed.timing };
  if ('at' in parsed.timing) delete draft.window;
  if ('window' in parsed.timing) delete draft.at;
  let change = { ...parsed.timing };
  if (parsed.action === 'events') {
    if (schedule.cadence !== 'annual') throw Error('Occasions are only available for annual routines.');
    const events = new Map(fields(schedule).events.map(row => [row.id, row]));
    for (const [id, edit] of parsed.edits) {
      if (edit === null) {
        if (!events.delete(id)) throw Error(`Unknown occasion ID: ${id}.`);
      } else events.set(id, edit);
    }
    change = { at: draft.at, events: [...events.values()] };
    draft.events = stampEvents(schedule, change.events, draft.at, now);
  } else if (schedule.cadence === 'annual') {
    throw Error('Edit the time of an annual routine through routines events.');
  }
  draft = parseSchedule(formatSchedule(draft), schedule.cadence, schedule.path);
  return { draft, change };
}

function format(result, json) {
  if (json) return `${JSON.stringify(result, null, 2)}\n`;
  return `${result.status}: ${result.id}\nDefinition: ${result.expectedDefinition}\n${JSON.stringify(result.timing, null, 2)}\nCurrent scheduled next occurrence (${result.nextState}): ${result.nextOccurrence ?? (result.nextState === 'disabled' ? 'not scheduled' : 'not established')}\nCalendar preview (${result.timezone}): ${result.previewOccurrences.join(', ') || 'none'}\n`;
}

/** No scheduler is opened or ticked. Preview/discard never write; a save changes only the selected definition. */
export async function runHostRoutineTiming(requestedRoot, args, { now = new Date(), save } = {}) {
  const parsed = parseRoutineTiming(args);
  const root = assertRuntimeAdmission(requestedRoot);
  const current = () => loadSchedules(root).schedules.find(row => row.id === parsed.id && row.cadence !== 'compatibility');
  const schedule = current();
  if (!schedule) throw Error('Unknown exact native routine ID; list candidates first.');
  const originalDefinition = scheduleDefinition(schedule);
  if (parsed.expectedDefinition && parsed.expectedDefinition !== originalDefinition && !parsed.discard) throw Error('Routine definition changed; reopen it before saving.');
  let actual = schedule;
  let status = parsed.discard ? 'discarded' : 'draft';
  if (!parsed.discard) {
    const { draft, change } = project(schedule, parsed, now);
    actual = draft;
    if (parsed.save) {
      if (!save) throw Error('The selected host must save this timing edit.');
      const changed = await save(parsed.id, { ...change, expectedDefinition: parsed.expectedDefinition });
      actual = current();
      if (!actual || scheduleDefinition(actual) !== scheduleDefinition(changed)) throw Error('Saved timing could not be verified. Reopen the routine.');
      status = 'saved';
    }
  }
  const inventory = await readRoutineInventory(root, { now, id: parsed.id, includeReports: false });
  const row = inventory.routines.find(row => row.id === parsed.id);
  // Preview calendar slots without admitting or dispatching anything, even for a disabled definition.
  const forecast = [];
  for (let i = 0; i < 5; i++) {
    const occurrence = nextOccurrence({ ...actual, enabled: true }, now, { notBefore: now, runs: forecast });
    if (!occurrence) break;
    forecast.push(occurrence);
  }
  const expectedDefinition = status === 'saved' ? scheduleDefinition(actual) : originalDefinition;
  if (scheduleDefinition(current()) !== expectedDefinition) throw Error('Routine definition changed; reopen it before saving.');
  const previewOccurrences = forecast.map(occurrence => occurrence.scheduledAt);
  return { status, id: actual.id, enabled: actual.enabled, expectedDefinition,
    timezone: actual.timezone, timing: fields(actual), nextState: row?.state ?? (actual.enabled ? 'unavailable' : 'disabled'), nextOccurrence: row?.nextOccurrence ?? null,
    previewOccurrence: previewOccurrences[0] ?? null, previewOccurrences };
}

/** CLI transport is closed over one authenticated endpoint; it never writes schedule files itself. */
export async function runRoutineTiming(requestedRoot, args) {
  const parsed = parseRoutineTiming(args);
  let home, dataRoot, address;
  try {
    home = await realpath(requestedRoot);
    if (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration') throw Error();
    dataRoot = assertRuntimeAdmission(home);
    address = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8'));
  } catch { throw Error('The selected Hobkin host is unavailable.'); }
  const { port, token } = address ?? {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid Hobkin host address.');
  let response, body;
  try {
    response = await fetch(`http://127.0.0.1:${port}/routine-timing`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(parsed.save ? 180000 : 8000),
      headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), 'X-Hobkin-Data-Root': encodeURIComponent(dataRoot), 'content-type': 'application/json' }, body: JSON.stringify({ args }) });
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.length; if (size > 65536) throw Error(); chunks.push(chunk); }
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw Error('Timing operation unavailable or result unknown; reopen the routine before retrying.'); }
  if (!response.ok && body?.ok === false && ['invalid', 'stale', 'declined', 'unavailable', 'indeterminate'].includes(body.code)) throw Error(`Timing operation ${body.code}; reopen the routine before retrying.`);
  if (!response.ok || body?.ok !== true || body.home !== home || !validTimingReceipt(body.result, parsed) || JSON.stringify(body).includes(token)) throw Error('Invalid timing receipt; reopen the routine before retrying.');
  return format(body.result, parsed.json);
}

function validTimingReceipt(result, parsed) {
  if (!result || Object.keys(result).some(key => !['status', 'id', 'enabled', 'expectedDefinition', 'timezone', 'timing', 'nextState', 'nextOccurrence', 'previewOccurrence', 'previewOccurrences'].includes(key)) ||
    result.id !== parsed.id || result.status !== (parsed.save ? 'saved' : parsed.discard ? 'discarded' : 'draft') ||
    typeof result.enabled !== 'boolean' || !/^[a-f0-9]{64}$/.test(result.expectedDefinition ?? '') || typeof result.timezone !== 'string' || !['scheduled', 'held', 'disabled', 'unavailable'].includes(result.nextState)) return false;
  if (!Array.isArray(result.previewOccurrences) || result.previewOccurrences.length > 5 || result.previewOccurrence !== (result.previewOccurrences[0] ?? null)) return false;
  for (const date of [result.nextOccurrence, result.previewOccurrence, ...result.previewOccurrences]) if (date !== null && (typeof date !== 'string' || !Number.isFinite(Date.parse(date)))) return false;
  try { scheduleTimes(result.timing); } catch { return false; }
  if (!result.timing || Object.keys(result.timing).some(key => !['at', 'window', 'events'].includes(key))) return false;
  if (result.timing.events !== undefined && (!Array.isArray(result.timing.events) || result.timing.events.length < 1 || result.timing.events.length > 100 || result.timing.events.some(row => !row || Object.keys(row).some(key => !['id','label','date','daysBefore'].includes(key)) || !exactId.test(row.id) || typeof row.label !== 'string' || typeof row.date !== 'string' || !Number.isInteger(row.daysBefore)))) return false;
  return true;
}
