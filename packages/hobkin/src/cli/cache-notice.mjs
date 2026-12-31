import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const cacheNoticeExtension = fileURLToPath(new URL('./cache-notice-extension.mjs', import.meta.url));

/** Pi computes misses before persisting the assistant message. Keep the notice as display data, never model context. */
export default function cacheNotices(pi, sdk) {
  let enabled, stats;
  pi.on('message_end', async ({ message }, ctx) => {
    if (message.role !== 'assistant' || !message.usage) return;
    if (enabled === undefined) {
      const { SettingsManager, getPackageDir } = sdk;
      enabled = SettingsManager.create(ctx.cwd, undefined, { projectTrusted: ctx.isProjectTrusted() }).getNotices().cacheMisses;
      // The pinned SDK ships its terminal's detector but does not export it from the package root.
      if (enabled) stats = await import(pathToFileURL(join(getPackageDir(), 'dist/core/cache-stats.js')).href);
    }
    if (!stats) return;
    const miss = stats.detectCacheMiss(ctx.sessionManager.getBranch(), message, { getModel: (provider, model) => ctx.modelRegistry.find(provider, model) });
    if (miss && (miss.missedTokens >= 20_000 || miss.missedCost >= 0.1)) {
      pi.appendEntry('hobkin-cache-miss', { tokens: miss.missedTokens, cost: miss.missedCost });
    }
  });
}
