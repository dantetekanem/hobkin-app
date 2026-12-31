import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// Copy the runtime outside this checkout. Only the libraries shipped without the agent are visible to it.
function isolated(t, code, env = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-no-agent-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'runtime');
  mkdirSync(join(cwd, 'node_modules/@earendil-works'), { recursive: true });
  for (const path of ['src', 'package.json', 'test/helpers/fake-rpc-pi.mjs']) {
    cpSync(new URL(`../${path}`, import.meta.url), join(cwd, path), { recursive: true });
  }
  for (const name of ['typebox', 'proper-lockfile', '@earendil-works/chord', '@earendil-works/pi-ai', '@earendil-works/pi-tui', '@earendil-works/pi-durable']) {
    symlinkSync(new URL(`../node_modules/${name}`, import.meta.url), join(cwd, 'node_modules', name), 'dir');
  }
  const result = spawnSync(process.execPath, ['--no-install', '-e', `
    import assert from 'node:assert/strict';
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import manifest from './package.json';
    const home = process.env.HOME;
    const root = process.env.HOBKIN_HOME;
    const name = '@earendil-works/pi-coding-agent';
    const version = manifest.peerDependencies[name];
    function install(project) {
      const dir = join(project, 'node_modules', name, 'dist');
      mkdirSync(join(dir, 'bundle'), { recursive: true });
      writeFileSync(join(project, 'package.json'), '{}');
      writeFileSync(join(dir, '../package.json'), JSON.stringify({ name, version, main: './dist/index.js' }));
      writeFileSync(join(dir, 'index.js'), 'export const marker = "private";');
      writeFileSync(join(dir, 'bundle/cli.js'), '');
      return dir;
    }
    ${code}
  `], { cwd, env: { HOME: home, HOBKIN_HOME: join(home, 'data'), ...env }, timeout: 12000, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

test('no coding agent: help, guide, setup and a launcher-backed app and work turn need only shipped libraries', t => {
  isolated(t, `
    import { main } from './src/cli/main.mjs';
    import { HobkinApplication } from './src/cli/application.mjs';
    import { atomicJson, initialize } from './src/cli/config.mjs';
    import { openPiSession } from './src/cli/pi-session.mjs';
    import { namingExtensions, runHarness } from './src/cli/harnesses.mjs';
    import { piCommand } from './src/cli/launcher.mjs';
    import { fakePiRpc } from './test/helpers/fake-rpc-pi.mjs';
    const output = { text: '', write(part) { this.text += part; } };
    assert.equal(await main(['--help'], output), 0);
    assert.equal(await main(['guide', 'brief'], output), 0);
    assert.equal(await main(['setup'], output, { exec: async () => '', proofTools: async () => ({ java: {} }) }), 0);
    assert.match(output.text, /missing +Pi:/);
    assert.throws(() => piCommand(undefined, []), /setup/i);
    const launcher = { command: ['custom-launcher', 'pi'], managedExtensions: true };
    const config = initialize(root, { cwd: root });
    const model = 'fixture/local';
    atomicJson(join(root, 'config.json'), { ...config, launcher, main: { cwd: root, model, effort: 'medium' } });
    const pi = fakePiRpc();
    const app = await HobkinApplication.open(root, {
      createMain: options => openPiSession(options, { spawnProcess: pi.spawnProcess, graceMs: 50 }),
    });
    try {
      assert.equal(pi.spawned[0].command, 'custom-launcher');
      assert.equal(app.snapshot.main.model, model);
      const work = fakePiRpc({ hello: null, script: {
        prompt(reply, _reject, command, { emit, run }) {
          reply({ disposition: 'started' });
          emit({ type: 'tool_execution_end', toolName: 'read', result: {} });
          void run(command.message);
        },
      } });
      const result = await namingExtensions(runHarness)({ id: crypto.randomUUID(), purpose: 'work-do', harness: 'pi', cwd: root,
        sessionFile: join(root, 'work.jsonl'), model, effort: 'medium', prompt: 'Go.', launcher },
        { spawnProcess: work.spawnProcess, readCompaction() { throw Error('Unexpected personal Pi settings'); } });
      assert.equal(result.status, 'completed', result.error);
      assert.equal(work.spawned[0].command, 'custom-launcher');
    } finally { await app.close(); }
  `);
});

test('no ancestor resolution or cached miss: terminal picks up the pinned private project after installation', t => {
  isolated(t, `
    import { piSdkEntry, piCliPath, loadPiSdk } from './src/cli/pi-installation.mjs';
    install(home);
    assert.equal(piSdkEntry(), null);
    assert.equal(piCliPath(), null);
    const dir = install(join(root, 'client/pi', version));
    assert.equal(piSdkEntry(), join(dir, 'index.js'));
    assert.equal(piCliPath(), join(dir, 'bundle/cli.js'));
    assert.equal((await loadPiSdk()).marker, 'private');
  `);
});

test('explicit Pi project is authoritative even when empty, ahead of a local package', t => {
  isolated(t, `
    import { piSdkEntry, piCliPath } from './src/cli/pi-installation.mjs';
    import { piCommand } from './src/cli/launcher.mjs';
    install(process.cwd());
    assert.equal(piSdkEntry(), null);
    assert.equal(piCliPath(), null);
    const dir = install(join(process.cwd(), 'private'));
    assert.equal(piSdkEntry(), join(dir, 'index.js'));
    assert.equal(piCommand(undefined, ['--version']).args[0], join(dir, 'bundle/cli.js'));
  `, { HOBKIN_PI_HOME: 'private' });
});

test('an external Pi can load Hobkin extensions with its own SDK', t => {
  isolated(t, `
    const { DefaultResourceLoader, SettingsManager } = await import(process.env.EXTERNAL_PI);
    const cwd = process.cwd();
    const loader = new DefaultResourceLoader({
      cwd, agentDir: home, settingsManager: SettingsManager.inMemory({}),
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      additionalExtensionPaths: ['hobkin', 'tool-loading'].map(key => join(cwd, 'src/cli', key + '-extension.mjs')),
    });
    await loader.reload();
    const { extensions, errors } = loader.getExtensions();
    assert.deepEqual(errors, []);
    const tools = new Map(extensions.flatMap(item => [...item.tools]));
    assert.ok(tools.has('tool_search'));
    const nameOfSkill = join(cwd, 'src/skills/presidential-brief/SKILL.md');
    const answer = await tools.get('load_skill').definition.execute('call', { name: nameOfSkill }, null, null, { cwd });
    assert.equal(answer.details.name, 'presidential-brief');
  `, { EXTERNAL_PI: import.meta.resolve('@earendil-works/pi-coding-agent'), PI_OFFLINE: '1', PI_TELEMETRY: '0' });
});
