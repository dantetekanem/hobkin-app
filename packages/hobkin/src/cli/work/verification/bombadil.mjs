import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BOMBADIL_SANDBOX_PROFILE, checkIsolation, createSandboxWorkspace, isPathInside,
  materializeCommitSnapshot, runInSandbox,
} from './sandbox.mjs';

const browserPaths = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];
const bombadilPaths = ['/opt/homebrew/bin/bombadil', '/usr/local/bin/bombadil', '/usr/bin/bombadil'];

function executable(candidates, repo) {
  for (const candidate of candidates) {
    try {
      const path = realpathSync(candidate);
      if (isPathInside(path, repo) || !statSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch { /* Try the next local installation. */ }
  }
}

// Bombadil 0.8's random walk requires a duration to stop. Only --reproduce describes a finite
// job independent of the computer's speed. Keep the binary in Git, never in reports or chat.
async function reproduce({ repo, head, rule, options }, isolation, execute) {
  const workspace = await createSandboxWorkspace(options.sandbox?.tmpBase);
  const { repoDir, work } = workspace;
  try {
    await materializeCommitSnapshot({ repo, head, destination: repoDir, signal: options.signal,
      requiredFiles: [rule.adapter, rule.fixture, rule.traceFile, ...rule.files] });
    const trace = join(repoDir, rule.traceFile);
    if (!statSync(trace).size) return 'unavailable';
    const args = ['browser', 'test', '--headless', '--reproduce', trace,
      '--output-path', join(work, 'result.bin'), pathToFileURL(join(repoDir, rule.fixture)).href, join(repoDir, rule.adapter)];
    const result = await execute({ sandboxExecPath: isolation.sandboxExecPath, args, cwd: repoDir, workspace, signal: options.signal });
    if (result.interrupted || result.exitSignal || options.signal?.aborted) return 'interrupted';
    if (result.spawnError) return 'unavailable';
    return result.code === 0 ? 'passed' : result.code === 2 ? 'violated' : 'unavailable';
  } finally { await workspace.cleanup(); }
}

export async function runBombadilProperty(request) {
  const { options, repo, rule, replay } = request;
  const isolation = checkIsolation(options.sandbox);
  if (!isolation.ok) return { state: 'unavailable', reason: isolation.reason };
  let execute = options.bombadil?.executor;
  if (!execute) {
    const bombadil = executable(options.bombadil?.binaries ?? bombadilPaths, repo);
    const chrome = executable(browserPaths, repo);
    if (!bombadil || !chrome) return { state: 'unavailable', reason: 'Bombadil and a local Chromium browser are required.' };
    execute = ({ workspace, ...launch }) => runInSandbox({
      ...launch, command: bombadil, profile: BOMBADIL_SANDBOX_PROFILE,
      defines: [['WORK', workspace.work], ['TOOLS', workspace.toolsDir],
        ['BOMBADIL_DIR', dirname(bombadil)], ['BROWSER_DIR', chrome.split('/Contents/')[0]]],
      env: { ...workspace.env, CHROME: chrome },
    });
  }
  const first = await reproduce(request, isolation, execute);
  if (first === 'passed') return { state: first, cases: 1 };
  if (first !== 'violated') return { state: first, reason: 'Bombadil did not complete the recorded scenario.' };
  const confirmed = replay ? first : await reproduce(request, isolation, execute);
  if (confirmed === 'interrupted') return { state: confirmed };
  if (confirmed !== 'violated') return { state: 'unavailable', reason: 'The browser violation did not reproduce.' };
  return { state: 'violated', trace: [`trace-${rule.digest}`], cases: 1 };
}
