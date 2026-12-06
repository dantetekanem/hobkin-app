import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import { callBridge } from './bridge.mjs';

/** The path hobkin loads with `--extension` into a native routine run (`namingExtensions` in `harnesses.mjs`). */
export const quietExtension = fileURLToPath(import.meta.url);

const description = readFileSync(new URL('../prompts/quiet-tool.md', import.meta.url), 'utf8').trim();

const parameters = Type.Object({
  summary: Type.String({ description: 'One concise sentence of what you checked and confirmed had no material change (max 240 chars).' }),
  cursor: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: 'Optional small JSON key/value cursor updates (e.g. lastCheckedAt, lastMessageId) to persist for the next run.' })),
  observed: Type.Optional(Type.Array(Type.String(), { description: 'Optional short labels of items/threads observed with no action needed (max 12).' })),
}, { additionalProperties: false });

/**
 * `hobkin_quiet`: lets a routine finish cleanly with zero report noise while updating its run log, hot memory,
 * and structured cursor over the run's own bridge (`bridge.mjs`).
 */
export const createQuietTool = () => ({
  name: 'hobkin_quiet',
  label: 'Quiet check',
  description,
  parameters,
  async execute(_id, params, signal, _update, ctx) {
    const { text } = await callBridge(ctx, { op: 'quiet', ...params }, signal);
    return { content: [{ type: 'text', text }], details: {} };
  },
});

export default function hobkinQuiet(pi) {
  pi.registerTool(createQuietTool());
}
