import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { jarPath, ownJava, TLA2TOOLS } from '../proof/tools.mjs';
import { successfulTlc } from './offline-checks.mjs';

const exec = promisify(execFile);
const image = 'ghcr.io/cirruslabs/macos-tahoe-base@sha256:65c3133a633fda8753cf1f71f2d55727792d534a2125b0032466563dcc8e58fd';
const tartHash = '5e079375399baeee828b053bc64fac0238a801cc0b5254344b4bc0c8a0626e69';
const start = `import os,socket,sys
nic,unused=socket.socketpair(socket.AF_UNIX,socket.SOCK_DGRAM)
# Keep the inert peer open across exec: Tart rejects a disconnected descriptor.
# Neither end is attached to a host interface or routed network.
nic.set_inheritable(True)
unused.set_inheritable(True)
os.execv(sys.argv[1],[sys.argv[1],'run',sys.argv[2],'--net-fd',str(nic.fileno()),'--no-graphics','--no-audio','--no-clipboard','--no-usb-accessories','--dir','inputs:'+sys.argv[3]+':ro'])`;

/** Runs on the owner, never in the candidate: it controls the guest lifetime, commands, and exit-code checks. */
export async function guestChecks({ projectPath, tree, head, version, configs }) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('The verifier needs an Apple silicon Mac.');
  const setting = async key => (await exec('/usr/bin/git', ['config', '--local', '--get', key], { cwd: projectPath })).stdout.trim();
  const tart = await realpath(await setting('hobkin.verificationTart'));
  if (createHash('sha256').update(await readFile(tart)).digest('hex') !== tartHash) throw Error('Expected signed Tart 2.42.0.');
  const tartHome = await realpath(await setting('hobkin.verificationTartHome'));
  const env = { HOME: homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TART_HOME: tartHome, TART_NO_AUTO_PRUNE: '1', TART_NO_TELEMETRY: '1' };
  const run = (args, timeout = 5 * 60000) => exec(tart, args, { env, timeout, maxBuffer: 64 * 1024 * 1024 });
  const name = `hobkin-check-${randomUUID()}`;
  const inputs = join(dirname(tree), 'inputs');
  await mkdir(inputs);
  await exec('/usr/bin/tar', ['-cf', join(inputs, 'candidate.tar'), '-C', tree, '.']);
  await copyFile(process.execPath, join(inputs, 'node'));
  await copyFile(await realpath(join(homedir(), '.local/share/mise/installs/bun/latest/bin/bun')), join(inputs, 'bun'));
  const toolsHome = join(homedir(), '.hobkin');
  if (createHash('sha256').update(await readFile(jarPath(toolsHome))).digest('hex') !== TLA2TOOLS.sha256) throw Error('Invalid TLC checksum.');
  await copyFile(jarPath(toolsHome), join(inputs, 'tlc.jar'));
  await cp(join(dirname(ownJava(toolsHome)), '..'), join(inputs, 'jdk'), { recursive: true });
  await exec('/usr/bin/tar', ['-czf', join(inputs, 'qmd.tgz'), '-C', '/opt/homebrew/lib/node_modules/@tobilu', 'qmd']);
  // The migration contract exercises these exact historical dependencies, never the owner's current scheduler.
  for (const [label, url, sha] of [
    ['scheduler', 'https://registry.npmjs.org/@jl1990/pi-scheduler/-/pi-scheduler-0.5.1.tgz', 'lBYu4DQiM1+a7O1e87MnfzVF/YvYl2F/Jep6ePvs874wv7DEsCV7UPezhWW6oNUvjXKlRHY7KG6t1+hPtv13Cg=='],
    ['croner', 'https://registry.npmjs.org/croner/-/croner-10.0.1.tgz', 'ixNtAJndqh173VQ4KodSdJEI6nuioBWI0V1ITNKhZZsO0pEMoDxz539T4FTTbSZ/xIOSuDnzxLVRqBVSvPNE2g=='],
  ]) {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error(`Cannot fetch ${label} fixture.`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (createHash('sha512').update(bytes).digest('base64') !== sha) throw Error(`Invalid ${label} fixture.`);
    await writeFile(join(inputs, `${label}.tgz`), bytes);
  }
  const guest = (...args) => run(['exec', name, ...args], 30 * 60000);
  const sh = command => guest('/bin/bash', '-ec', command);
  const activate = 'export HOME=/tmp/check/home TMPDIR=/tmp/check/tmp PATH=/tmp/check/tools:/tmp/check/tree/node_modules/.bin:/tmp/check/tree/packages/hobkin/node_modules/.bin:/usr/bin:/bin:/usr/sbin:/sbin HOBKIN_TLC=1 HOBKIN_TLC_JAR="/Volumes/My Shared Files/inputs/tlc.jar" JAVA_HOME="/Volumes/My Shared Files/inputs/jdk" HOBKIN_TEST_SCHEDULER=/tmp/check/scheduler CI=1 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1; ';
  await run(['clone', image, name], 60 * 60000);
  let vm;
  try {
    await run(['set', name, '--cpu', '4', '--memory', '8192']);
    vm = spawn('/usr/bin/python3', ['-c', start, tart, name, inputs], { env, stdio: 'ignore' });
    // tart exec uses the guest agent's virtio socket. The disconnected virtual NIC never reaches the owner or the internet.
    const deadline = Date.now() + 180000;
    while (true) {
      if (vm.exitCode !== null || Date.now() > deadline) throw Error('Isolated macOS verifier failed to boot.');
      try { await run(['exec', name, '/bin/test', '-r', '/Volumes/My Shared Files/inputs/candidate.tar'], 5000); break; }
      catch { await delay(1000); }
    }
    await sh(`mkdir -p /tmp/check/{tools,home/.bun/bin,tmp,tree}; cd '/Volumes/My Shared Files/inputs'; cp node bun /tmp/check/tools; ln -s /tmp/check/tools/bun /tmp/check/home/.bun/bin/bun; tar -xf candidate.tar -C /tmp/check/tree; tar -xf qmd.tgz -C /tmp/check; ln -s /tmp/check/qmd/bin/qmd /tmp/check/tools/qmd; mkdir -p /tmp/check/scheduler/node_modules/croner; tar -xf scheduler.tgz -C /tmp/check/scheduler --strip-components=1; tar -xf croner.tgz -C /tmp/check/scheduler/node_modules/croner --strip-components=1; ${activate} test "$(node --version)" = '${version}'`);
    const results = [];
    for (const [label, dir, globs] of [
      ['app', '.', ['shared/test/**/*.test.ts', 'host/test/**/*.test.ts', 'ui/test/**/*.test.ts', 'integrations/*/test/**/*.test.ts']],
      ['review', 'packages/change-review', ['test/**/*.test.ts']], ['cli', 'packages/hobkin', ['test/**/*.test.mjs']],
    ]) {
      const { stdout } = await sh(`${activate} cd /tmp/check/tree/${dir}; node --test --test-concurrency=4 --test-reporter=spec ${globs.map(g => `'${g}'`).join(' ')}`);
      const count = /^ℹ tests (\d+)$/m.exec(stdout)?.[1];
      if (!Number(count) || !/^ℹ fail 0$/m.test(stdout) || !/^ℹ cancelled 0$/m.test(stdout)) throw Error(`Incomplete ${label} suite`);
      const skipped = Number(/^ℹ skipped (\d+)$/m.exec(stdout)?.[1]);
      const optionalBrowser = label === 'app' ? ['agent follow distinguishes reading from layout changes and opens at newest', 'custom requests go to main hobkin through the chat and preserve drafts; host palettes apply live, once'] : [];
      const expected = optionalBrowser.filter(title => stdout.split('\n').some(line => line.startsWith(`﹣ ${title} (`) && line.endsWith('# SKIP')));
      if (skipped !== expected.length || !/^ℹ todo 0$/m.test(stdout)) throw Error(`${label}: required checks were skipped.`);
      results.push(`${label}: ${count - skipped} passed` + (skipped ? ` (${skipped} opt-in browser tests not run)` : ''));
    }
    for (const cfg of configs) {
      if (!/^_specs\/(?:[\w-]+\/)*[\w-]+\.cfg$/.test(cfg)) throw Error('Invalid model configuration.');
      const { stdout } = await sh(`${activate} cd /tmp/check/tree/${dirname(cfg)}; '/Volumes/My Shared Files/inputs/jdk/bin/java' -Xmx4g -cp '/Volumes/My Shared Files/inputs/tlc.jar' tlc2.TLC -workers 2 -config '${cfg.split('/').pop()}' '${cfg.split('/').pop().replace(/\.cfg$/, '.tla')}'`);
      if (!successfulTlc(stdout)) throw Error(`TLC did not complete: ${cfg}`);
    }
    return { tests: `${head} on ${version}, macOS: ${results.join('; ')}`, models: `${head}: TLC ${TLA2TOOLS.version} passed ${configs.join(', ')}` };
  } finally {
    if (vm) await run(['stop', name]).catch(() => {});
    await run(['delete', name]);
  }
}
