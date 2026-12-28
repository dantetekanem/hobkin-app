import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runGuideCommand } from '../src/cli/guide.mjs';

const ENTRY = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const PROMPTS = new URL('../src/prompts/', import.meta.url);
const TOPICS = ['features', 'brief', 'memory', 'tell', 'hand-off', 'durables', 'wakes', 'holds', 'back', 'outside', 'learning', 'settings', 'questions', 'search', 'show', 'experiment', 'conference', 'routines', 'canvas', 'widgets', 'pet', 'files-changed', 'work-mode', 'deploy', 'taste', 'alerts', 'branches', 'ask', 'model', 'proofs', 'stack', 'flags'];
const promptFile = name => readFileSync(new URL(`${name}.md`, PROMPTS), 'utf8');
/** Two guides are put together: the page each home gets beside its routines with what the main chat does to them, and the shipped skill without its header. */
const KEPT_ELSEWHERE = {
  routines: () => `${promptFile('routine-setup')}\n${promptFile('routine-settings')}`,
  brief: () => `${promptFile('../skills/presidential-brief/SKILL').replace(/^---\n[\s\S]*?\n---\n\s*/, '')}\n`,
};
const guideFile = topic => KEPT_ELSEWHERE[topic]?.() ?? promptFile(`${topic}-guide`);

/** The real `hobkin` command, run from an empty folder whose home does not exist: a guide needs no workspace. */
function hobkin(t, args) {
  const folder = mkdtempSync(join(tmpdir(), 'hobkin-guide-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return spawnSync(process.execPath, [ENTRY, ...args], {
    cwd: folder, encoding: 'utf8', timeout: 20000, env: { ...process.env, HOBKIN_HOME: join(folder, 'no-home') },
  });
}

test('each topic is its whole guide', () => {
  for (const topic of TOPICS) assert.equal(runGuideCommand([topic]), guideFile(topic), topic);
});

test('the command prints a guide with no home', t => {
  for (const topic of ['canvas', 'brief']) {
    const run = hobkin(t, ['guide', topic]);
    assert.equal(run.status, 0, `${topic}: ${run.stderr}`);
    assert.equal(run.stdout, guideFile(topic), topic);
  }
});

test('list, help and the bare command name every topic, and anything else is refused with the topics', t => {
  for (const args of [['guide'], ['guide', 'list'], ['guide', 'help']]) {
    const run = hobkin(t, args);
    assert.equal(run.status, 0, run.stderr);
    for (const topic of TOPICS) assert.match(run.stdout, new RegExp(`^  ${topic} `, 'm'), `${args.join(' ')}: ${topic}`);
  }
  for (const args of [['guide', 'nope'], ['guide', 'canvas', 'more'], ['guide', '../durable']]) {
    const run = hobkin(t, args);
    assert.notEqual(run.status, 0, args.join(' '));
    assert.match(run.stderr, /Usage: hobkin guide .*work-mode/, args.join(' '));
  }
});

test('every guide a prompt sends an agent to is one the command prints', () => {
  const named = new Set();
  // The main chat and the durable Hobkins read a list of topics, each with when it applies.
  for (const name of ['v2-runtime', 'durable']) {
    const [, list] = promptFile(name).split(/^## Guides$/m);
    const topics = [...list.matchAll(/^- `([a-z-]+)`: /gm)].map(([, topic]) => topic);
    assert.ok(topics.length > 0, name);
    for (const topic of topics) named.add(topic);
  }
  for (const name of readdirSync(PROMPTS).filter(file => file.endsWith('.md'))) {
    for (const [, topic] of readFileSync(new URL(name, PROMPTS), 'utf8').matchAll(/hobkin guide ([a-z][a-z-]*)/g)) named.add(topic);
  }
  for (const topic of named) assert.ok(TOPICS.includes(topic) || topic === 'list', topic);
});
