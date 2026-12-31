import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { browserSection } from '../src/cli/browser-prompt.mjs';
import { GUIDES, runGuideCommand } from '../src/cli/guide.mjs';
import { buildInvocation, workDirections } from '../src/cli/harnesses.mjs';
import { BUILD_GUIDES, BUILD_PARTS, buildDirectionsOf, buildPartsFor, partText } from '../src/cli/work/build-directions.mjs';
import { initialize } from '../src/cli/config.mjs';
import { pulseFile } from '../src/cli/work/build-pulse-run.mjs';
import { startBuild } from '../src/cli/work/build-start.mjs';
import { RAISE_KEY } from '../src/cli/work/improvement-keys.mjs';
import { agentStates, chooseProject, readProject } from '../src/cli/work/store.mjs';
import { repository } from './helpers/work-fixture.mjs';
import { READY_KEY, RECORDED } from '../src/cli/work/yolo-parts.mjs';

const prompt = name => readFileSync(new URL(`../src/prompts/${name}.md`, import.meta.url), 'utf8');
const id = '11111111-1111-4111-8111-111111111111';

function request(t, extra = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'hobkin-build-directions-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return { id, harness: 'pi', cwd, model: null, effort: 'medium', prompt: 'The request.', sessionFile: join(cwd, 'job.jsonl'), purpose: 'work-do', ...extra };
}

const appended = ({ args }) => args.flatMap((arg, index) => (arg === '--append-system-prompt' ? [args[index + 1]] : []));
const ordinary = { id: 'a1', kind: 'fix', title: 'A fix', brief: 'What is wrong.' };
const issue = { repo: 'owner/name', number: 3 };
const raiseAsked = { rate: 6.2, scores: ['coverage'], needs: ['coverage scored 3, under 5'], items: [], failing: [], limits: null };

/** Each kind of item, with the parts its run reads after the ground and the core. */
const KINDS = [
  [ordinary, {}, ['order', 'item']],
  [{ ...ordinary, kind: 'pr-fix' }, {}, ['pr-fix']],
  [{ ...ordinary, kind: 'pr-fix', attempts: 1 }, {}, ['pr-fix', 'resume']],
  [{ ...ordinary, key: READY_KEY }, {}, ['yolo-ready']],
  [{ ...ordinary, reviewAsked: true, issue: { repo: 'owner/name', number: 3 } }, { checklist: true }, ['item', 'review', 'issue', 'acceptance']],
  [{ ...ordinary, modelAsked: { machines: [{ name: 'Checkout', files: ['checkout.mjs'] }] } }, {}, ['model-asked', 'model']],
  [{ ...ordinary, reviewAsked: true, attempts: 1 }, {}, ['item', 'review']],
  [{ ...ordinary, workNote: 'Rename it.' }, {}, ['order', 'item', 'note']],
  [{ ...ordinary, attempts: 2 }, {}, ['order', 'item', 'resume']],
  [{ ...ordinary, workCheckpoint: { head: 'abc' } }, {}, ['order', 'item', 'resume']],
  [{ ...ordinary, issue: { repo: 'owner/name', number: 3 } }, {}, ['order', 'item', 'issue']],
  [ordinary, { checklist: true }, ['order', 'item', 'acceptance']],
  [{ ...ordinary, key: 'machine:Checkout' }, {}, ['order', 'item', 'model', 'proofs']],
  [{ ...ordinary, key: 'safety:tests' }, {}, ['order', 'item', 'proofs']],
  [{ ...ordinary, workNote: 'Rename it.', attempts: 3, issue: { repo: 'owner/name', number: 3 } }, { checklist: true }, ['order', 'item', 'note', 'resume', 'issue', 'acceptance']],
  [{ ...ordinary, raiseAsked }, {}, ['order', 'item', 'raise-asked']],
  [{ ...ordinary, raiseAsked, workNote: 'Rename it.', attempts: 1, issue }, { checklist: true }, ['order', 'item', 'note', 'raise-asked', 'resume', 'issue', 'acceptance']],
  // What the readiness work left on its own branch comes back as a change to raise, not as another readiness check.
  [{ ...ordinary, key: READY_KEY, raiseAsked }, {}, ['order', 'item', 'raise-asked']],
  // The user can ask for a review of a change on its way back, and that run is both.
  [{ ...ordinary, raiseAsked, reviewAsked: true }, {}, ['item', 'review', 'raise-asked']],
  [{ ...ordinary, key: `${RAISE_KEY}suite:0123456789ab` }, {}, ['order', 'item']],
  [{ ...ordinary, key: `${RAISE_KEY}visibility:2026-12-28` }, {}, ['order', 'item']],
  [{ ...ordinary, key: `${RAISE_KEY}model:Checkout.tla:2026-12-28` }, {}, ['order', 'item', 'model', 'proofs']],
  [{ ...ordinary, key: `${RAISE_KEY}coverage:2026-12-28` }, {}, ['order', 'item', 'proofs']],
  [{ ...ordinary, key: `${RAISE_KEY}proof:2026-12-28`, raiseAsked }, {}, ['order', 'item', 'raise-asked', 'proofs']],
];

/** What a run of this item can read: its directions, and each guide they name. */
function readable(item, facts) {
  const text = buildDirectionsOf(buildPartsFor(item, facts));
  const guides = [...new Set([...text.matchAll(/work\.guides\.([a-z-]+)/g)].map(([, topic]) => topic))];
  return [text, ...guides.map(topic => runGuideCommand([topic]))].join('\n');
}

/** A work prompt without the lines that mark a section as one kind of run's. */
const unmarked = text => text.replace(/^<!-- (?:for: .+|\/for) -->\n/gm, '');

test('classic is the two prompts, whole for a run that does not say what it is about', t => {
  assert.deepEqual(appended(buildInvocation(request(t))), [prompt('background'), unmarked(prompt('work-do'))]);
  assert.equal(workDirections('work-do'), `${prompt('background')}\n${unmarked(prompt('work-do'))}`);
});

test("a classic run that says what it is about reads its own kind's sections and no other's", t => {
  const own = {
    review: 'go through the branch with it', 'model-asked': '## A model Hobkin sent back for', 'raise-asked': '## A change Hobkin sent back to raise',
    'yolo-ready': '## A YOLO readiness item',
    'pr-fix': '## A `pr-fix` item', proofs: '### Proof work lands by itself',
  };
  for (const [item] of KINDS) {
    const about = buildPartsFor(item);
    const [, text] = appended(buildInvocation(request(t, { workAbout: about })));
    for (const [kind, words] of Object.entries(own)) assert.equal(text.includes(words), about.includes(kind), `${kind} for ${about}`);
    assert.doesNotMatch(text, /<!--/);
    assert.match(text, /## Work within the assignment[\s\S]*## Steps[\s\S]*## Rules[\s\S]*## Report/);
    assert.equal(workDirections('work-do', { workAbout: about }), `${prompt('background')}\n${text}`, 'the same on every engine');
  }
  assert.throws(() => buildInvocation(request(t, { workAbout: 'review' })), /work run kinds/);
});

test('a look reads its own focus', t => {
  const heads = {
    study: ['`study`', '`guide`'], guide: ['`guide`'], bugs: ['a lens'], 'state-machines': ['`state-machines`'], ideas: ['`ideas`'], watch: ['`watch`'], signals: ['`signals`'],
  };
  for (const [focus, sections] of Object.entries(heads)) {
    const text = workDirections('work-look', { workAbout: [focus] });
    assert.deepEqual([...text.matchAll(/^## When the focus is (.+)$/gm)].map(([, name]) => name), sections, focus);
    assert.match(text, /## File what you find/, focus);
  }
});

test('with classic, as Work starts, a build loads no pulse and keeps no record', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-classic-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const checkout = repository(base, 'api');
  chooseProject(root, checkout, 'important');
  const run = '11111111-1111-4111-8111-111111111111';

  const built = await startBuild(root, readProject(root, 'api'), { id: 'item-1', kind: 'fix', title: 'Fix it', brief: 'It is wrong.', branch: 'hobkin/fix-it' }, { run, startedAt: new Date().toISOString(), cwd: checkout });

  assert.deepEqual(built, {}, 'the request is what it was before');
  assert.equal(existsSync(pulseFile(root, 'api', run)), false);
});

test("an ordinary item's directions are under half of today's and hold no other kind's text", () => {
  const parts = buildPartsFor(ordinary);
  assert.deepEqual(parts, ['order', 'item']);

  const text = buildDirectionsOf(parts);
  const today = Buffer.byteLength(workDirections('work-do'));
  assert.ok(Buffer.byteLength(text) * 2 < today, `${Buffer.byteLength(text)} bytes against today's ${today}`);
  for (const other of BUILD_PARTS.filter(part => !parts.includes(part))) assert.ok(!text.includes(partText(other)), other);
});

test("each kind of item gets its own section and no other's", () => {
  for (const [item, facts, parts] of KINDS) {
    assert.deepEqual(buildPartsFor(item, facts), parts, JSON.stringify(item));

    const text = buildDirectionsOf(parts);
    let from = 0;
    for (const name of ['core', ...parts]) {
      const at = text.indexOf(partText(name), from);
      assert.ok(at >= from, `${name} is missing or out of order for ${parts}`);
      from = at + partText(name).length;
    }
    for (const other of BUILD_PARTS.filter(part => !parts.includes(part))) assert.ok(!text.includes(partText(other)), `${other} in ${parts}`);
  }
  // Every part is some item's, so none is written and never read.
  assert.deepEqual([...new Set(KINDS.flatMap(([, , parts]) => parts))].sort(), [...BUILD_PARTS].sort());
});

test('every field a command checks is named where its kind of item can read it', () => {
  const needs = [
    [ordinary, {}, [...agentStates, 'summary', 'proof', 'left', 'reason', 'pr', 'blockedOn', 'condition', 'path', 'baseHead', 'finding', 'key', 'message',
      'acceptance', 'head', 'checks', 'criterion', 'status', 'evidence', 'stack', 'title', 'branch', 'item', 'worked', 'reached', 'note', 'kind', 'brief']],
    [{ ...ordinary, reviewAsked: true }, {}, ['quality', 'rating', 'reason', 'head', 'notices', 'launch', 'undo', 'how', 'risk', 'lookAt', 'flag', 'name', 'expires',
      'code', 'one-way', 'forward-fix', 'two-phase', 'permanent', 'branch', 'pr']],
    [{ ...ordinary, key: READY_KEY }, {}, [...RECORDED, 'ready', 'how', 'notApplicable', 'branch', 'proof', 'user', 'title', 'step', 'deploys', 'done', 'summary']],
    [{ ...ordinary, kind: 'pr-fix' }, {}, ['work.item.ships', 'proof', 'done', 'summary', 'dropped', 'reason']],
    [{ ...ordinary, modelAsked: { machines: [] } }, {}, ['work.item.modelAsked.machines', 'branch', 'summary', 'proof', 'left']],
    [{ ...ordinary, raiseAsked }, {}, ['work.item.raiseAsked', 'needs', 'scores', 'items', 'criterion', 'at', 'do', 'why', 'failing', 'limits', 'mostLines', 'mostAreas',
      'checksStay', 'rate', 'work.item.review.scores', 'branch', 'pr', 'summary', 'proof']],
    [ordinary, { checklist: true }, ['acceptance', 'head', 'checks', 'criterion', 'status', 'evidence', 'passed', 'failed', 'pending']],
  ];
  for (const [item, facts, fields] of needs) {
    const text = readable(item, facts);
    for (const field of fields) assert.match(text, new RegExp(`(^|[^A-Za-z-])${field.replaceAll('.', '\\.')}([^A-Za-z-]|$)`), `${field} for ${buildPartsFor(item, facts)}`);
  }
});

test('every guide a build names is one Hobkin prints and the request carries', () => {
  const texts = ['ground', 'core', ...BUILD_PARTS].map(partText);
  const named = new Set(texts.flatMap(text => [...text.matchAll(/work\.guides\.([a-z-]+)/g)].map(([, topic]) => topic)));

  assert.deepEqual([...named].sort(), [...BUILD_GUIDES].sort());
  for (const topic of BUILD_GUIDES) {
    assert.ok(Object.hasOwn(GUIDES, topic), topic);
    assert.ok(runGuideCommand([topic]).trim().length > 0, topic);
  }
});

test("the pulse arm's directions read evidence before the suite", () => {
  for (const [item, facts] of KINDS.filter(([, , parts]) => parts.includes('item'))) {
    assert.match(buildDirectionsOf(buildPartsFor(item, facts)), /read what is already known: `work\.commands\.evidence`/);
  }
});

test("a build's parts take the place of both prompts, for a do run on a code project only", t => {
  const parts = ['order', 'item', 'issue'];
  assert.deepEqual(appended(buildInvocation(request(t, { buildParts: parts }))), [buildDirectionsOf(parts)]);
  assert.equal(workDirections('work-do', { buildParts: parts }), buildDirectionsOf(parts));

  assert.throws(() => buildInvocation(request(t, { buildParts: ['order', 'nope'] })), /build part/i);
  assert.throws(() => buildInvocation(request(t, { buildParts: 'order' })), /build part/i);
  assert.throws(() => buildInvocation(request(t, { buildParts: [] })), /build part/i);
  assert.throws(() => buildInvocation(request(t, { purpose: 'work-look', buildParts: parts })), /Only a build/);
  assert.throws(() => buildInvocation(request(t, { workPrompt: 'work-goal-do', buildParts: parts })), /Only a build/);
});

test('the directions carry the browser section the setting chooses', () => {
  const usual = buildDirectionsOf(['order', 'item']);
  const native = buildDirectionsOf(['order', 'item'], { nativeBrowser: true });

  assert.ok(usual.includes(browserSection('background', 'default')));
  assert.ok(native.includes(browserSection('background', 'native')));
  assert.ok(!native.includes(browserSection('background', 'default')));
  assert.ok(!usual.includes('{browser}'));
});

test('both build prompts state that published or draft work.landing authorizes work.openPull without asking', () => {
  for (const [label, text] of [
    ['build/core', buildDirectionsOf(['order', 'item'])],
    ['work-do', workDirections('work-do', { workAbout: ['order', 'item'] })],
  ]) {
    assert.match(text, /`work\.landing` is `published` or `draft`.*standing authorization to push.*`work\.openPull` \(`hobkin work run-pr`\)/, label);
    assert.match(text, /do not stop at `branch` or ask the user for push or pull-request permission/, label);
    assert.match(text, /Only when `work\.landing` is `off` must nothing be pushed/, label);
    assert.match(text, /`dependency:`/, label);
  }
});
