// Records the local engine API and reads its input archive. Never runs the command in the request.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [log, image, mode, ...args] = process.argv.slice(2);
appendFileSync(join(log, 'calls'), JSON.stringify(args) + '\n');
if (args.includes('info')) {
  console.log(JSON.stringify({ version: { Version: mode === 'upgrade' ? '5.5.0' : '5.4.2' }, host: { arch: 'amd64', cgroupVersion: 'v2', cgroupControllers: ['cpu', 'memory', 'pids'],
    security: { rootless: mode !== 'rootful', seccompEnabled: true } } }));
} else if (args.includes('inspect')) {
  console.log(JSON.stringify([{ Id: mode === 'wrong image' ? 'wrong' : image.slice(7), Os: 'linux', Architecture: 'amd64' }]));
} else if (args.includes('run')) {
  const entries = await new Bun.Archive(await Bun.stdin.arrayBuffer()).files();
  const files = {};
  for (const [name, file] of entries) files[name] = await file.text();
  writeFileSync(join(log, 'received'), JSON.stringify(files));
  if (mode === 'timeout' || mode === 'abort') setTimeout(() => {}, 60_000);
  else if (mode === 'proof') process.stdout.write(files['fixture/nonce']?.trim() ?? 'missing input');
  else if (mode === 'output') process.stdout.write('x'.repeat(256 * 1024));
  else { console.log('fixture stdout'); console.error('fixture stderr'); process.exitCode = 7; }
} else if (!args.includes('rm')) process.exitCode = 125;
