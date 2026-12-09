import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { atomicJson, initialize, loadConfig, setFeedback, setTelemetryUpload } from '../src/cli/config.mjs';

const configURL = new URL('../src/cli/config.mjs', import.meta.url).href;
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'hobkin-config-write-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.hobkin');
  const config = initialize(root, { cwd: home });
  atomicJson(join(root, 'config.json'), { ...config, telemetryUpload: { enabled: true }, feedback: { enabled: true }, learning: { enabled: false } });
  return { home, root };
}

// Stop a disposable writer at an exact synchronous boundary. No timing guesses, production processes, or actual settings are involved.
async function stoppedWriter(t, { home, root }, point) {
  const child = spawn(process.execPath, ['-e', `
    import fs, { writeSync } from 'node:fs';
    import { updateConfig } from ${JSON.stringify(configURL)};
    const root = ${JSON.stringify(root)};
    const point = ${JSON.stringify(point)};
    function stop() {
      writeSync(1, 'ready');
      process.kill(process.pid, 'SIGSTOP');
      throw Error('Unexpected fixture resume');
    }
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (point === 'before rename') stop();
      rename(from, to);
      if (point === 'after rename') stop();
    };
    updateConfig(root, config => {
      if (point === 'before writing') stop();
      return { ...config, learning: { enabled: true } };
    });
  `], { env: { ...process.env, HOME: home, HOBKIN_HOME: root }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited; });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const ready = await Promise.race([
    once(child.stdout, 'data').then(([chunk]) => chunk.toString()),
    exited.then(() => { throw Error(`Fixture exited before its stop point: ${stderr}`); }),
  ]);
  assert.equal(ready, 'ready');
  return async () => {
    child.kill('SIGKILL');
    const [, signal] = await exited;
    assert.equal(signal, 'SIGKILL');
  };
}

for (const point of ['before writing', 'before rename', 'after rename']) {
  test(`config edit stays exclusive and can recover a writer lost ${point}`, async t => {
    const paths = fixture(t);
    const before = loadConfig(paths.root);
    const loseWriter = await stoppedWriter(t, paths, point);
    const visible = point === 'after rename' ? { ...before, learning: { enabled: true } } : before;
    assert.deepEqual(loadConfig(paths.root), visible);
    assert.throws(() => setFeedback(paths.root, false), /configuration is busy/);
    assert.deepEqual(loadConfig(paths.root), visible);
    await loseWriter();
    // Recovery must preserve the visible complete JSON and allow privacy opt-outs after the crash.
    setFeedback(paths.root, false);
    setTelemetryUpload(paths.root, false);
    assert.deepEqual(loadConfig(paths.root), { ...visible, feedback: { enabled: false }, telemetryUpload: { enabled: false } });
  });
}

test('an abandoned empty lock from the previous implementation does not block a new setter', t => {
  const { root } = fixture(t);
  writeFileSync(join(root, 'config-write.lock'), '', { flag: 'wx', mode: 0o600 });
  const before = loadConfig(root);
  setFeedback(root, false);
  assert.deepEqual(loadConfig(root), { ...before, feedback: { enabled: false } });
});
