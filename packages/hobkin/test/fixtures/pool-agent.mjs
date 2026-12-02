#!/usr/bin/env bun
// A stand-in for Pi in the compute pool's tests (085-compute-pool): the worker runs it exactly as it runs Pi, with
// the job's workspace as its folder and the prompt as its last argument. It follows `POOL-TEST:` lines in the prompt,
// in order, and prints its report on stdout, as `pi --print` does.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

const prompt = process.argv.at(-1) ?? '';
const job = process.env.HOBKIN_POOL_JOB ?? 'none';
const said = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function revision() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'none';
  }
}

const startedAt = Date.now();
for (const line of prompt.split('\n')) {
  const match = /^POOL-TEST: (\w+)(?: (.*))?$/.exec(line.trim());
  if (!match) continue;
  const [, step, rest = ''] = match;
  if (step === 'report') said.push(`hostname=${hostname()} revision=${revision()} job=${job} cwd=${process.cwd()}`);
  else if (step === 'edit') {
    const [file, ...words] = rest.split(' ');
    writeFileSync(join(process.cwd(), file), `${words.join(' ')}\n`);
    said.push(`edited ${file}`);
  } else if (step === 'count') appendFileSync(rest, `${job}\n`);
  else if (step === 'wait') {
    while (!existsSync(rest)) await sleep(25);
  } else if (step === 'sleep') await sleep(Number(rest) || 0);
  else if (step === 'times') appendFileSync(rest, `${JSON.stringify({ job, startedAt, endedAt: Date.now() })}\n`);
  else if (step === 'fail') {
    process.stderr.write(`failed on purpose: ${rest}\n`);
    process.exit(3);
  }
}
process.stdout.write(`${said.join('\n') || 'done'}\n`);
