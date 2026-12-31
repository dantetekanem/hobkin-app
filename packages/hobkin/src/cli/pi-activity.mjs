import { plugin } from 'bun';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { piSdkUrl } from './pi-installation.mjs';
import { durableCompaction } from './pi-compaction.mjs';

const image = part => part?.type === 'image' && typeof part.data === 'string';

/**
 * Resolve the installed npm `undici` package entry nearest to Pi's resolved module path.
 * Bun resolves bare `"undici"` imports to its built-in stub (which has no `install()`), so
 * unbundled Pi's `http-dispatcher.js` would silently leave `fetch` and `WebSocket` on Bun's
 * native client instead of Pi's pinned undici dispatcher. Never searches `cwd` or escapes `pkgDir`.
 */
export function resolvePiUndici(fromUrl) {
  let dir = dirname(fromUrl.startsWith('file:') ? fileURLToPath(fromUrl) : fromUrl);
  while (true) {
    const pkgDir = join(dir, 'node_modules', 'undici');
    const pkgJson = join(pkgDir, 'package.json');
    if (existsSync(pkgJson)) {
      try {
        const manifest = JSON.parse(readFileSync(pkgJson, 'utf8'));
        const main = typeof manifest?.main === 'string' && manifest.main.trim() ? manifest.main.trim() : 'index.js';
        const entry = resolve(pkgDir, main);
        if ((entry === pkgDir || entry.startsWith(pkgDir + sep)) && existsSync(entry)) return entry;
      } catch {
        // Ignore unreadable/malformed manifests and continue walking up.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function rewriteUndiciImport(source, undiciEntry) {
  if (!undiciEntry) return source;
  return source.replace(/(^\s*import\b[^\n]*?\bfrom\s*)(["'])undici\2/gm, `$1${JSON.stringify(pathToFileURL(undiciEntry).href)}`);
}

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

const canonical = file => {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
};

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

if (import.meta.main) {
  // Pi's unbundled CLI lets this child scope its adapters to the RPC writer, HTTP dispatcher
  // and AgentSession without modifying Pi's installation or the host's SDK.
  const rawSdk = piSdkUrl();
  const sdk = pathToFileURL(canonical(fileURLToPath(rawSdk))).href;
  const httpDispatchers = [...new Set([
    fileURLToPath(new URL('./core/http-dispatcher.js', rawSdk)),
    canonical(fileURLToPath(new URL('./core/http-dispatcher.js', sdk))),
  ])];
  const undiciEntry = resolvePiUndici(rawSdk) ?? resolvePiUndici(sdk);
  // Register before importing any Pi module so transitive loads of http-dispatcher.js never cache Bun's stub undici.
  // Match exact symlink and canonical paths in the filter so onLoad never intercepts unrelated files or returns undefined.
  if (undiciEntry) {
    const httpDispatcherFilter = new RegExp(`^(?:${httpDispatchers.map(escapeRegex).join('|')})$`);
    plugin({
      name: 'hobkin-pi-undici',
      setup(build) {
        build.onLoad({ filter: httpDispatcherFilter }, ({ path }) => ({
          contents: rewriteUndiciImport(readFileSync(path, 'utf8'), undiciEntry),
          loader: 'js',
        }));
      },
    });
  }
  const rpcPaths = new Set([
    fileURLToPath(new URL('./modes/rpc/rpc-mode.js', rawSdk)),
    canonical(fileURLToPath(new URL('./modes/rpc/rpc-mode.js', sdk))),
  ]);
  const { toJsonEvent } = await import(new URL('./modes/json-event.js', sdk).href);
  const sessionPaths = new Set([
    fileURLToPath(new URL('./core/agent-session.js', rawSdk)),
    canonical(fileURLToPath(new URL('./core/agent-session.js', sdk))),
  ]);
  // Voice lookups share the durable run kind, but only durable chats own team controls.
  const localChat = process.env.HOBKIN_RUN_KIND === 'durable' && process.env.PI_TEAMS_PARENT_CONTROLS === '1';
  const pi = localChat && await import(new URL('./core/compaction/index.js', sdk).href);
  const guard = pi ? durableCompaction(pi) : null;
  plugin({
    name: 'hobkin-pi-activity',
    setup(build) {
      build.onResolve({ filter: /^\.\.\/json-event\.js$/ }, ({ importer }) => {
        if (rpcPaths.has(importer) || rpcPaths.has(canonical(importer))) return { namespace: 'hobkin', path: 'activity' };
      });
      build.onLoad({ namespace: 'hobkin', filter: /^activity$/ }, () => ({
        loader: 'object', exports: { toJsonEvent(event) {
          guard?.observe(event);
          return activityEvent(toJsonEvent(event));
        } },
      }));
      if (!guard) return;
      build.onResolve({ filter: /^\.\/compaction\/index\.js$/ }, ({ importer }) => {
        if (sessionPaths.has(importer) || sessionPaths.has(canonical(importer))) return { namespace: 'hobkin', path: 'compaction' };
      });
      build.onLoad({ namespace: 'hobkin', filter: /^compaction$/ }, () => ({
        loader: 'object', exports: { ...pi, compact: guard.compact, shouldCompact: guard.shouldCompact },
      }));
    },
  });
  await import(new URL('./cli.js', sdk).href);
}
