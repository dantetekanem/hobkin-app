import { plugin } from 'bun';
import { fileURLToPath } from 'node:url';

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
  // Pi 1.10 has no CLI event filter. Its unbundled CLI exposes the same JSON event
  // converter as a module. Adapt only the RPC writer's import in this child, never
  // the host, extensions, provider, session store, RPC replies or extension dialogs.
  const sdk = import.meta.resolve('@earendil-works/pi-coding-agent');
  const rpc = fileURLToPath(new URL('./modes/rpc/rpc-mode.js', sdk));
  const { toJsonEvent } = await import(new URL('./modes/json-event.js', sdk).href);
  plugin({
    name: 'hobkin-pi-activity',
    setup(build) {
      build.onResolve({ filter: /^\.\.\/json-event\.js$/ }, ({ importer }) => {
        if (importer === rpc) return { namespace: 'hobkin', path: 'activity' };
      });
      build.onLoad({ namespace: 'hobkin', filter: /^activity$/ }, () => ({
        loader: 'object', exports: { toJsonEvent: event => activityEvent(toJsonEvent(event)) },
      }));
    },
  });
  await import(new URL('./cli.js', sdk).href);
}
