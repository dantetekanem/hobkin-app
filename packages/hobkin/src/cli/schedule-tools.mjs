import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import { STOP_ON, WAKE_ON } from './agent-schedules.mjs';
import { readVersioned } from './file-version.mjs';

/**
 * The tools an agent keeps its own schedules with (056-agent-schedules): `hobkin_schedule` makes one and
 * `hobkin_schedules` lists, cancels, pauses, resumes or runs one now. They run in Hobkin, which knows the agent by who
 * asks: the main chat by its own bridge, a run by its own pipe (`schedule-extension.mjs`). The names are not the Pi
 * scheduler's, which a run given these does not load (`namingExtensions` in `harnesses.mjs`).
 */

export const SCHEDULE_TOOL = 'hobkin_schedule';
export const SCHEDULES_TOOL = 'hobkin_schedules';
export const BACKGROUND_TOOL = 'hobkin_background';
export const SCHEDULE_TOOLS = Object.freeze([SCHEDULE_TOOL, SCHEDULES_TOOL, BACKGROUND_TOOL]);

const wordsCache = new Map();
const words = name => {
  const file = fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));
  return readVersioned(wordsCache, file, () => readFileSync(file, 'utf8').trim(), 8);
};
const oneOf = values => Type.Union(values.map(value => Type.Literal(value)));

// Only the types: Hobkin checks the bounds, so a schedule past them is refused in Hobkin's own words.
const scheduleParameters = Type.Object({
  name: Type.Optional(Type.String({ description: 'A few words the user sees, up to 80 characters.' })),
  command: Type.Optional(Type.String({ description: 'The shell command to run each time, up to 4000 characters. Leave it out for a plain wake.' })),
  note: Type.String({ description: 'What to do when it wakes you, 1 to 1000 characters.' }),
  in: Type.Optional(Type.String({ description: 'When it first fires, as a duration such as 90s, 10m or 1h30m.' })),
  at: Type.Optional(Type.String({ description: "When it first fires, in the user's time zone: a 24-hour clock time such as 19:30, or a date and time such as 2026-11-27T09:00." })),
  every: Type.Optional(Type.String({ description: 'Repeat this often: from 1m for shell commands with wakeOn change, failure or success, or from 5m for plain timed wakes and wakeOn always. Without it, it fires once.' })),
  wakeOn: Type.Optional(oneOf(WAKE_ON)),
  stopOn: Type.Optional(oneOf(STOP_ON)),
  pendingExit: Type.Optional(Type.Array(Type.Integer(), { description: 'Exit codes, 0 to 255, that mean "not yet".' })),
  maxRuns: Type.Optional(Type.Integer({ description: 'At most this many runs. No cap unless you say.' })),
  maxWakes: Type.Optional(Type.Integer({ description: 'At most this many wakes, 1 to 50. Default 12.' })),
  expiresIn: Type.Optional(Type.String({ description: 'Its lifetime, 1m to 7d (such as 2h or 3d). Default 2h.' })),
  timeoutMs: Type.Optional(Type.Integer({ description: 'How long one run may take, 5000 to 600000. Default 120000.' })),
}, { additionalProperties: false });

const schedulesParameters = Type.Object({
  action: oneOf(['list', 'cancel', 'pause', 'resume', 'run']),
  id: Type.Optional(Type.String({ description: 'The schedule, for every action but list.' })),
}, { additionalProperties: false });

const answer = details => ({ content: [{ type: 'text', text: details.text ?? JSON.stringify(details) }], details });

/** `make(params, signal)` answers `{ text, schedule }` or throws the refusal. Hobkin supplies it; a tool without it says so. */
export function createAgentScheduleTool(make) {
  return {
    name: SCHEDULE_TOOL,
    label: 'Schedule for yourself',
    description: words('schedule-tool'),
    parameters: scheduleParameters,
    async execute(_id, params, signal) {
      signal?.throwIfAborted();
      if (!make) throw Error('Schedules are not available here.');
      return answer(await make(params, signal));
    },
  };
}

/** `manage(params, signal)` answers what the action did, or throws the refusal. */
export function createAgentSchedulesTool(manage) {
  return {
    name: SCHEDULES_TOOL,
    label: 'Your schedules',
    description: words('schedules-tool'),
    parameters: schedulesParameters,
    async execute(_id, params, signal) {
      signal?.throwIfAborted();
      if (!manage) throw Error('Schedules are not available here.');
      return answer(await manage(params, signal));
    },
  };
}

/** Immediate commands share the schedule bridge's authenticated owner, not its timer or output limits. */
export function createBackgroundTool(background) {
  return {
    name: BACKGROUND_TOOL,
    label: 'Background commands',
    description: words('background-tool'),
    parameters: Type.Object({
      action: oneOf(['start', 'list', 'status', 'output', 'stop', 'restart']),
      id: Type.Optional(Type.String({ description: 'Command id, except for start and list.' })),
      command: Type.Optional(Type.String({ description: 'Start only: shell command to run once.' })),
      name: Type.Optional(Type.String({ description: 'Start only: short name shown to the user.' })),
      note: Type.Optional(Type.String({ description: 'Start only: wake me on completion with this note.' })),
    }, { additionalProperties: false }),
    async execute(_id, params, signal) {
      signal?.throwIfAborted();
      if (!background) throw Error('Background commands are not available here.');
      return answer(await background(params));
    },
  };
}

/** Tools served through the same private bridge. */
export const agentScheduleTools = handler => ({
  [SCHEDULE_TOOL]: createAgentScheduleTool(handler?.make),
  [SCHEDULES_TOOL]: createAgentSchedulesTool(handler?.manage),
  [BACKGROUND_TOOL]: createBackgroundTool(handler?.background),
});
