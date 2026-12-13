// A stand-in for Podman in the tests of `hobkin pool check` (098-check-evidence). It answers what the isolated runner
// asks of its engine, records every call, reads the archive a run is given, and then ends the way `behaviour.json`
// beside its log says: what to print, how long to take and which exit code. It never runs the command in the request.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [log, image, ...args] = process.argv.slice(2);
appendFileSync(join(log, 'calls'), `${JSON.stringify(args)}\n`);
const file = join(log, 'behaviour.json');
const behaviour = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
// Each write is waited for, so everything printed has left before the process ends.
const print = (stream, text) => new Promise(resolve => stream.write(text, resolve));

if (args.includes('info')) {
  await print(process.stdout, JSON.stringify({ version: { Version: behaviour.version ?? '5.4.2' }, host: { arch: 'amd64', cgroupVersion: 'v2',
    cgroupControllers: ['cpu', 'memory', 'pids'], security: { rootless: true, seccompEnabled: true } } }));
} else if (args.includes('inspect')) {
  await print(process.stdout, JSON.stringify([{ Id: image.slice(7), Os: 'linux', Architecture: 'amd64' }]));
} else if (args.includes('run')) {
  const files = {};
  for (const [name, entry] of await new Bun.Archive(await Bun.stdin.arrayBuffer()).files()) files[name] = await entry.text();
  writeFileSync(join(log, 'received'), JSON.stringify(files));
  // The enable-time self-test sends a nonce and expects it back.
  if (behaviour.proof) await print(process.stdout, files['fixture/nonce']?.trim() ?? 'missing input');
  if (behaviour.sleepMs) await new Promise(resolve => setTimeout(resolve, behaviour.sleepMs));
  if (behaviour.fill) await print(process.stdout, 'x'.repeat(behaviour.fill));
  if (behaviour.stdout) await print(process.stdout, behaviour.stdout);
  if (behaviour.stderr) await print(process.stderr, behaviour.stderr);
  process.exitCode = behaviour.exit ?? 0;
} else if (!args.includes('rm')) process.exitCode = 125;
