import { fileURLToPath } from 'node:url';
import { openPulse } from './work/build-pulse-run.mjs';

/**
 * The observer of a build run (097-build-pulse). hobkin loads it into every do run with `--extension`, in both arms
 * (`namingExtensions` in `harnesses.mjs`), and names the run's pulse record in `HOBKIN_BUILD_PULSE`. It listens to
 * tool results only, so there is no call it could stop: each result is handed to the run's pulse
 * (`work/build-pulse-run.mjs`), which keeps what was seen and, in the arm that speaks, gives back the lines to add
 * after the tool's own result. A run with no record named, or with one that cannot be read, is left exactly as it is.
 */
export const buildPulseExtension = fileURLToPath(import.meta.url);

/** The variable that names the run's pulse record, by its path. */
export const BUILD_PULSE_ENV = 'HOBKIN_BUILD_PULSE';

export default function buildPulse(pi, { env = process.env } = {}) {
  // The path is read once and taken out of this process's environment, so the commands the run starts never inherit it.
  const file = env[BUILD_PULSE_ENV];
  if (env === process.env) delete process.env[BUILD_PULSE_ENV];
  if (typeof file !== 'string' || !file) return;
  const pulse = openPulse(file);
  pi.on('tool_result', (event, ctx) => {
    try {
      const text = pulse.result(event, ctx?.cwd ?? process.cwd());
      if (!text) return undefined;
      // The tool's own result stays as it was. Content given back alone would drop the machine-readable result, so it goes back with it.
      return { content: [...event.content, { type: 'text', text }], structuredContent: event.structuredContent };
    } catch {
      // Watching never changes a result.
      return undefined;
    }
  });
}
