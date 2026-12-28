import { plugin } from 'bun';
import { fileURLToPath } from 'node:url';
import { durableCompaction } from './pi-compaction.mjs';

const image = part => part?.type === 'image' && typeof part.data === 'string';

// Job activity reads text, call metadata and errors. Images belong to Pi's tool caller,
// model and saved transcript. Never edit their shared objects or inspect arbitrary tool data.
function toolResult(result) {
  const pictures = Array.isArray(result?.content) && result.content.some(image);
  const structured = image(result?.structuredContent); // read also returns the image to codemode here
  if (!pictures && !structured) return result;
  const copy = { ...result };
  if (pictures) copy.content = result.content.filter(part => !image(part));
  if (structured) delete copy.structuredContent;
  return copy;
}

const message = value => value?.role === 'toolResult' ? toolResult(value) : value;

/** One event in, one event out, before Pi serializes its activity stream. */
export function activityEvent(event) {
  switch (event.type) {
    case 'tool_execution_update': return { ...event, partialResult: toolResult(event.partialResult) };
    case 'tool_execution_end': return { ...event, result: toolResult(event.result) };
    case 'message_start':
    case 'message_end': return event.message?.role === 'toolResult' ? { ...event, message: toolResult(event.message) } : event;
    case 'turn_end': return { ...event, toolResults: event.toolResults.map(message) };
    case 'agent_end': return { ...event, messages: event.messages.map(message) };
    default: return event;
  }
}

if (import.meta.main) {
  // Pi's unbundled CLI lets this child scope its adapters to the RPC writer and
  // AgentSession without modifying Pi's installation or the host's SDK.
  const sdk = import.meta.resolve('@earendil-works/pi-coding-agent');
  const rpc = fileURLToPath(new URL('./modes/rpc/rpc-mode.js', sdk));
  const { toJsonEvent } = await import(new URL('./modes/json-event.js', sdk).href);
  const session = fileURLToPath(new URL('./core/agent-session.js', sdk));
  // Voice lookups share the durable run kind, but only durable chats own team controls.
  const localChat = process.env.HOBKIN_RUN_KIND === 'durable' && process.env.PI_TEAMS_PARENT_CONTROLS === '1';
  const pi = localChat && await import(new URL('./core/compaction/index.js', sdk).href);
  const guard = pi ? durableCompaction(pi) : null;
  plugin({
    name: 'hobkin-pi-activity',
    setup(build) {
      build.onResolve({ filter: /^\.\.\/json-event\.js$/ }, ({ importer }) => {
        if (importer === rpc) return { namespace: 'hobkin', path: 'activity' };
      });
      build.onLoad({ namespace: 'hobkin', filter: /^activity$/ }, () => ({
        loader: 'object', exports: { toJsonEvent(event) {
          guard?.observe(event);
          return activityEvent(toJsonEvent(event));
        } },
      }));
      if (!guard) return;
      build.onResolve({ filter: /^\.\/compaction\/index\.js$/ }, ({ importer }) => {
        if (importer === session) return { namespace: 'hobkin', path: 'compaction' };
      });
      build.onLoad({ namespace: 'hobkin', filter: /^compaction$/ }, () => ({
        loader: 'object', exports: { ...pi, compact: guard.compact, shouldCompact: guard.shouldCompact },
      }));
    },
  });
  await import(new URL('./cli.js', sdk).href);
}
