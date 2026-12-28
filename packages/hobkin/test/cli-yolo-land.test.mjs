import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkBar, readBar } from '../src/cli/work/bar.mjs';
import { declineItem, mergeItem } from '../src/cli/work/controls.mjs';
import { paths, readProject, setProjectPaused, updateItem, writeMode } from '../src/cli/work/store.mjs';
import { mergeCandidate } from '../src/cli/work/tree.mjs';
import { yoloPass } from '../src/cli/work/yolo-pass.mjs';
import { writeYoloReports, yoloReports, yoloStatus } from '../src/cli/work/yolo-report.mjs';
import { setYoloRules } from '../src/cli/work/yolo-rules.mjs';
import { readinessOf, setYolo, setYoloProject } from '../src/cli/work/yolo.mjs';
import { commit, git } from './helpers/work-fixture.mjs';
import { finished, itemsOf, makeReady, NOW, reworked, stateOf, suiteSaying, survey, workspace } from './helpers/yolo-fixture.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const mainOf = (h, slug = 'api') => git(h.checkouts[slug], 'rev-parse', 'main');
const parentsOf = (h, sha) => git(h.checkouts.api, 'rev-list', '--parents', '-n', '1', sha).split(' ').slice(1);
const itemOf = (h, { id }) => itemsOf(h).find(item => item.id === id);
const shownOf = (h, { id }) => yoloStatus(h.root, NOW).projects.find(({ slug }) => slug === 'api').changes.find(change => change.item === id);
const whyOf = (h, change) => shownOf(h, change)?.why;
const heldBy = (h, change) => (({ why, setting }) => ({ why, setting }))(shownOf(h, change));
const holds = (h, commitish, file) => git(h.checkouts.api, 'ls-tree', '--name-only', commitish).split('\n').includes(file);

/** A ready project with one finished change on it, rated 10. */
async function oneChange(t, title = 'Fix login') {
  const h = workspace(t);
  makeReady(h);
  const change = finished(h, title);
  await survey(h);
  return { h, change };
}

/** The same, with the default branch's own tests run and passing, as the look before a pass leaves it. */
async function checkedChange(t) {
  const { h, change } = await oneChange(t);
  await checkBar(h.root, { projects: [readProject(h.root, 'api')], suite: suiteSaying(() => 'passed').suite, now: NOW });
  return { h, change };
}

test('a change lands as the very commit its project\'s tests passed on, and what is known of the default branch is known at once', async t => {
  const { h, change } = await checkedChange(t);
  const before = mainOf(h);
  const { suite, runs } = suiteSaying(() => 'passed');

  const [merged] = await yoloPass(h.root, { now: NOW, suite });

  assert.equal(runs.length, 1);
  assert.deepEqual([merged.target, mainOf(h)], [runs[0], runs[0]]);
  assert.deepEqual(parentsOf(h, runs[0]), [before, change.head]);
  assert.deepEqual([readBar(h.root, 'api').tests.state, readBar(h.root, 'api').tests.head], ['passed', runs[0]]);
  assert.deepEqual([itemOf(h, change).state, itemOf(h, change).landed.route], ['merged', 'yolo']);
});

test('a change whose tests fail on the commit that would land goes back to its agent in the same pass, saying which, and lands once they pass', async t => {
  const { h, change } = await oneChange(t);
  const before = mainOf(h);
  const { suite, runs } = suiteSaying(({ commit: sha }) => (sha === before || holds(h, sha, 'mended.txt') ? 'passed' : 'failed'));
  const why = 'its project\'s tests fail on the commit that would land: 2 tests fail: refunds, totals.';

  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), []);
  assert.equal(mainOf(h), before);
  const { state, raiseAsked } = itemOf(h, change);
  assert.deepEqual([state, raiseAsked.needs, raiseAsked.failing], ['open', [why], ['refunds', 'totals']]);
  // The default branch was never checked, so it was, to know whose failure this is.
  assert.deepEqual(runs.map(sha => sha === before), [false, true]);
  assert.equal(readinessOf(h.root, 'api').parts.tests.by, 'hobkin');

  // A run that left nothing new leaves the same commit, which is not run again. It waits, saying why.
  updateItem(h.root, 'api', change.id, { state: 'branch', raiseAsked: null }, NOW);
  assert.deepEqual(await yoloPass(h.root, { now: NOW + HOUR, suite }), []);
  assert.deepEqual([runs.length, stateOf(h, change), whyOf(h, change)], [2, 'branch', why]);

  // What its agent adds is another commit, so it is run the same day.
  reworked(h, change, 'mended.txt');
  await survey(h);
  assert.equal((await yoloPass(h.root, { now: NOW + 2 * HOUR, suite })).length, 1);
  assert.deepEqual([runs.length, stateOf(h, change)], [3, 'merged']);
});

test('a failure costs one run where the default branch was checked at that very commit, and it is the change\'s own', async t => {
  const { h, change } = await checkedChange(t);
  const { suite, runs } = suiteSaying(() => 'failed');
  await yoloPass(h.root, { now: NOW, suite });
  assert.deepEqual([runs.length, stateOf(h, change)], [1, 'open']);

  // Where that branch moved since, it is run once more, since what the user added may be what fails.
  const { h: later, change: waiting } = await checkedChange(t);
  commit(later.checkouts.api, 'theirs.txt', 'theirs\n');
  await survey(later);
  await yoloPass(later.root, { now: NOW, suite });
  assert.deepEqual([runs.length, stateOf(later, waiting)], [3, 'branch']);
  assert.match(whyOf(later, waiting), /^its project's tests fail on the default branch too, so it waits until they pass there/);
});

test('a branch that moved since its survey, or that somebody merged, has no tests run for it', async t => {
  const moved = await oneChange(t);
  git(moved.h.checkouts.api, 'switch', '-q', moved.change.branch);
  commit(moved.h.checkouts.api, 'more.txt', 'more\n');
  git(moved.h.checkouts.api, 'switch', '-q', 'main');
  const merged = await oneChange(t);
  git(merged.h.checkouts.api, 'merge', '-q', '--no-ff', '-m', 'By hand', merged.change.branch);

  for (const { h, change } of [moved, merged]) {
    const before = mainOf(h);
    const { suite, runs } = suiteSaying(() => 'passed');
    assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), []);
    assert.deepEqual([runs, mainOf(h), stateOf(h, change)], [[], before, 'branch']);
  }
});

test('a change whose tests fail stays where it is when YOLO mode was turned off meanwhile', async t => {
  const { h, change } = await oneChange(t);
  const before = mainOf(h);
  const { suite, runs } = suiteSaying(({ commit: sha }) => {
    if (sha === before) return 'passed';
    setYolo(h.root, { on: false }, NOW);
    return 'failed';
  });
  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), []);
  assert.deepEqual([stateOf(h, change), itemOf(h, change).raiseAsked], ['branch', undefined]);
  assert.equal(runs.length, 1, 'no other run starts to learn whose failure it is');
});

test('a change the user answered while the tests of another ran stays as they left it', async t => {
  const kept = change => (h, { id }) => updateItem(h.root, 'api', id, change, NOW);
  const answers = [
    ['declined', (h, change) => declineItem(h.root, 'api', change.id, NOW)],
    ['merged', (h, change) => mergeItem(h.root, 'api', change.id, { now: NOW })],
    // Given to a session of its own, which only the list of what may land says.
    ['branch', kept({ withMainAgent: { until: '2999-01-01T00:00:00Z', doing: 'rebasing it' } })],
    // Offered as a pull request or moved to another branch, so what the pass listed is not what it is now.
    ['pr', kept({ state: 'pr', pr: 'https://github.invalid/the-user/api/pull/7' })],
    ['branch', kept({ branch: 'hobkin/another' })],
  ];
  for (const [left, answer] of answers) {
    const h = workspace(t);
    makeReady(h);
    const tried = finished(h, 'Fix login');
    // Its score alone would send it back to its agent, once the pass comes to it.
    const low = finished(h, 'Raise coverage', { numbers: { coverage: 3 }, item: { key: 'yolo:raise:coverage:2026-06-01' } });
    await survey(h);
    let said = null;
    const { suite } = suiteSaying(async () => {
      said ??= await answer(h, low);
      return 'failed';
    });

    await yoloPass(h.root, { now: NOW, suite });
    assert.ok(itemOf(h, tried).yoloCheck, 'the other one had its tests run first');
    assert.deepEqual([stateOf(h, low), itemOf(h, low).raiseAsked], [left, undefined]);
  }
});

test('a change that fails where the default branch fails too waits for that, is not told to fix it, and is tried again once it passes there', async t => {
  const { h, change } = await oneChange(t);
  const broken = suiteSaying(() => 'failed');

  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite: broken.suite }), []);
  assert.match(whyOf(h, change), /^its project's tests fail on the default branch too, so it waits until they pass there/);
  const { ready, parts } = readinessOf(h.root, 'api');
  assert.deepEqual([ready, parts.tests.state, parts.tests.line], [false, 'todo', '2 tests fail: refunds, totals.']);

  // Each pass leaves it with its agent's work untouched, and runs nothing for it.
  assert.deepEqual(await yoloPass(h.root, { now: NOW + HOUR, suite: broken.suite }), []);
  assert.equal(broken.runs.length, 2);
  assert.equal(stateOf(h, change), 'branch');

  // The user mends the default branch, and the next check of it says so.
  commit(h.checkouts.api, 'mended.txt', 'mended\n');
  await survey(h);
  const mended = suiteSaying(() => 'passed');
  await checkBar(h.root, { projects: [readProject(h.root, 'api')], suite: mended.suite, now: NOW + 2 * HOUR });
  assert.equal((await yoloPass(h.root, { now: NOW + 2 * HOUR, suite: mended.suite })).length, 1);
  assert.equal(stateOf(h, change), 'merged');
});

test('a default branch or a branch that moved while the tests ran lands nothing', async t => {
  const { h, change } = await checkedChange(t);
  const moved = suiteSaying(() => {
    commit(h.checkouts.api, 'theirs.txt', 'theirs\n');
    return 'passed';
  });
  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite: moved.suite }), []);
  assert.equal(git(h.checkouts.api, 'log', '-1', '--format=%s', 'main'), 'theirs', 'the user\'s own commit stands');
  assert.equal(stateOf(h, change), 'branch');

  const pushed = suiteSaying(() => {
    git(h.checkouts.api, 'switch', '-q', change.branch);
    commit(h.checkouts.api, 'more.txt', 'more\n');
    git(h.checkouts.api, 'switch', '-q', 'main');
    return 'passed';
  });
  const before = mainOf(h);
  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite: pushed.suite }), []);
  assert.deepEqual([mainOf(h), stateOf(h, change)], [before, 'branch']);
});

test('nothing lands on a default branch in the middle of a rebase, wherever that stopped, since the end of the rebase would take it away again', async t => {
  const rebase = (folder, ...how) => assert.throws(() => git(folder, 'rebase', '-q', ...how, 'theirs'));
  // What the user has is a commit of their own on the default branch, and another line of it, as fetched, that conflicts with theirs.
  const stoppedIn = {
    'the project\'s own folder': ({ repo }) => {
      rebase(repo);
      return repo;
    },
    'a linked worktree': ({ h, repo }) => {
      const tree = join(h.base, 'tree');
      git(repo, 'switch', '-qc', 'elsewhere');
      git(repo, 'worktree', 'add', '-q', tree, 'main');
      rebase(tree);
      return tree;
    },
    'one that applies patches': ({ repo }) => {
      rebase(repo, '--apply');
      return repo;
    },
    'a rebase of a branch on top of it, which moves it along': ({ repo }) => {
      git(repo, 'switch', '-qc', 'on-top');
      commit(repo, 'top.txt', 'top\n');
      rebase(repo, '--update-refs');
      return repo;
    },
  };
  for (const [where, stop] of Object.entries(stoppedIn)) {
    const { h, change } = await oneChange(t);
    const repo = h.checkouts.api;
    git(repo, 'switch', '-qc', 'theirs');
    commit(repo, 'app.txt', 'theirs\n');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'app.txt', 'mine\n');
    await survey(h);
    const folder = stop({ h, repo });
    const before = mainOf(h);
    const { suite } = suiteSaying(() => 'passed');

    assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), [], where);
    assert.deepEqual([mainOf(h), stateOf(h, change)], [before, 'branch'], where);
    const why = `main is in the middle of a rebase in ${folder}, so nothing merged. Finish or abort that rebase first.`;
    assert.equal(whyOf(h, change), `its last landing was refused: ${why}`);
    // The user's own word would lose it as well.
    await assert.rejects(mergeItem(h.root, 'api', change.id, { now: NOW }), { message: `"Fix login" did not merge: ${why}` });

    git(folder, 'rebase', '--abort');
    assert.equal((await yoloPass(h.root, { now: NOW, suite })).length, 1, where);
    assert.equal(stateOf(h, change), 'merged', where);
  }
});

test('a landing that is refused says why and is tried again each pass, with no other run of a suite that said nothing', async t => {
  for (const said of ['unknown', 'passed']) {
    const h = workspace(t);
    makeReady(h);
    const change = finished(h, 'Fix login', { file: 'app.txt', text: 'two\n' });
    await survey(h);
    const { suite, runs } = suiteSaying(() => said);
    await checkBar(h.root, { projects: [readProject(h.root, 'api')], suite, now: NOW });
    // What the user is typing in the same file.
    writeFileSync(join(h.checkouts.api, 'app.txt'), 'mine\n');
    const pass = now => yoloPass(h.root, { now, suite });

    assert.deepEqual([await pass(NOW), runs.length, stateOf(h, change)], [[], 2, 'branch'], said);
    assert.match(whyOf(h, change), /^its last landing was refused: Local uncommitted changes overlap this merge\./);
    writeYoloReports(h.root, { now: NOW });
    assert.match(yoloReports(h.root, new Set())[0].body, /"Fix login": a bug fix rated 10\. Each pass tries to land it, and its last landing was refused: Local uncommitted changes/);
    if (said === 'unknown') {
      const written = () => readFileSync(paths(h.root, 'api').items, 'utf8');
      const known = written();
      assert.deepEqual([await pass(NOW + HOUR), runs.length], [[], 2], 'it says nothing more the same day');
      assert.equal(written(), known, 'and the same refusal is not written at each pass');
      git(h.checkouts.api, 'commit', '--allow-empty', '-qm', 'Other work');
      assert.deepEqual([await pass(NOW + 2 * HOUR), runs.length], [[], 3], 'the default branch moved on, so another commit would land');
      assert.deepEqual([await pass(NOW + DAY + 2 * HOUR), runs.length], [[], 4], 'a day later its cause may be gone');
    }

    git(h.checkouts.api, 'checkout', '-q', '--', 'app.txt');
    assert.equal((await pass(NOW + DAY + 3 * HOUR)).length, 1, said);
    assert.equal(stateOf(h, change), 'merged');
  }
});

test('a change its suite said nothing of, as on the default branch, has it run again as soon as it runs there', async t => {
  const { h, change } = await oneChange(t);
  const before = mainOf(h);
  let said = 'unknown';
  const { suite, runs } = suiteSaying(() => said);
  const check = now => checkBar(h.root, { projects: [readProject(h.root, 'api')], suite, now });
  await check(NOW);
  // A file of the user's own stands where the change adds one, so nothing lands yet.
  writeFileSync(join(h.checkouts.api, `${change.branch.replaceAll('/', '-')}.txt`), 'mine\n');
  assert.deepEqual([await yoloPass(h.root, { now: NOW + 5 * HOUR, suite }), mainOf(h), runs.length], [[], before, 2]);

  said = 'passed';
  await check(NOW + DAY);
  git(h.checkouts.api, 'clean', '-qf');
  assert.equal((await yoloPass(h.root, { now: NOW + DAY, suite })).length, 1);
  assert.deepEqual([runs.length, stateOf(h, change)], [4, 'merged']);
});

test('a change known to say nothing today leaves the test run of a pass to the next change', async t => {
  const h = workspace(t);
  makeReady(h);
  const blocked = finished(h, 'Fix login', { file: 'app.txt', text: 'two\n' });
  const { suite, runs } = suiteSaying(() => 'unknown');
  await survey(h);
  await checkBar(h.root, { projects: [readProject(h.root, 'api')], suite, now: NOW });
  // What the user is typing in the same file.
  const typing = () => writeFileSync(join(h.checkouts.api, 'app.txt'), 'mine\n');
  typing();
  assert.deepEqual([await yoloPass(h.root, { now: NOW, suite }), runs.length], [[], 2]);

  git(h.checkouts.api, 'checkout', '-q', '--', 'app.txt');
  // The larger one, so its turn comes second.
  const next = finished(h, 'Fix logout', { file: 'logout.txt', text: 'one\ntwo\nthree\n' });
  await survey(h);
  typing();
  assert.equal((await yoloPass(h.root, { now: NOW + HOUR, suite })).length, 1);
  assert.deepEqual([runs.length, stateOf(h, blocked), stateOf(h, next)], [3, 'branch', 'merged']);
});

test('a branch its own folder still has edits on lands nothing and says so, with no test run for it', async t => {
  const { h, change } = await oneChange(t);
  git(h.checkouts.api, 'switch', '-q', change.branch);
  writeFileSync(join(h.checkouts.api, 'app.txt'), 'mine\n');
  const { suite, runs } = suiteSaying(() => 'passed');
  assert.deepEqual([await yoloPass(h.root, { now: NOW, suite }), runs, stateOf(h, change)], [[], [], 'branch']);
  assert.match(whyOf(h, change), /^its last landing was refused: The review branch still has uncommitted changes\./);

  // That was said of one commit, and nothing refused the next.
  git(h.checkouts.api, 'checkout', '-q', '--', 'app.txt');
  reworked(h, change, 'more.txt');
  await survey(h);
  assert.equal(whyOf(h, change), null);
});

test('what the user says while the tests run stands: a switch, a pause, a rule or a no lands nothing', async t => {
  const said = {
    'YOLO mode off': h => setYolo(h.root, { on: false }, NOW),
    'YOLO mode off on the project': h => setYoloProject(h.root, 'api', false, NOW),
    'Work mode off': h => writeMode(h.root, { enabled: false }),
    'the project paused': h => setProjectPaused(h.root, 'api', true),
    'a fix no longer merges by itself': h => setYoloRules(h.root, null, { kinds: ['performance'] }),
    'no to the change': (h, change) => declineItem(h.root, 'api', change.id, NOW),
    'an agent sent back to it': (h, change) => updateItem(h.root, 'api', change.id, { state: 'open', workNote: 'Name it better.' }, NOW),
  };
  for (const [what, say] of Object.entries(said)) {
    const { h, change } = await checkedChange(t);
    const before = mainOf(h);
    const { suite, runs } = suiteSaying(() => {
      say(h, change);
      return 'passed';
    });
    assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), [], what);
    assert.equal(runs.length, 1, what);
    assert.equal(mainOf(h), before, what);
    assert.equal(readBar(h.root, 'api').tests.head, before, `${what}: a pass on a commit that never landed says nothing of the default branch`);
  }
});

test('a change the tests cannot run on is tried once more a day later, then goes back to its agent, and lands by its rating where Hobkin has no suite', async t => {
  const { h, change } = await oneChange(t);
  const before = mainOf(h);
  const passing = suiteSaying(() => 'passed');
  await checkBar(h.root, { projects: [readProject(h.root, 'api')], suite: passing.suite, now: NOW });

  // The change took the install or the tests away, so what they would have said is not known.
  const { suite, runs } = suiteSaying(() => 'unknown');
  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), []);
  assert.equal(mainOf(h), before);
  assert.equal(whyOf(h, change), 'Hobkin could not run its project\'s tests on the commit that would land: Its install is not there.');
  assert.deepEqual(await yoloPass(h.root, { now: NOW + HOUR, suite }), []);
  assert.deepEqual([runs.length, stateOf(h, change)], [1, 'branch'], 'it is not its agent\'s to fix, and it is not run again the same day');
  // A day later the cause may be gone. Twice at one commit, while the default branch runs its own, is the change's doing.
  await yoloPass(h.root, { now: NOW + DAY, suite });
  assert.deepEqual([runs.length, stateOf(h, change), itemOf(h, change).raiseAsked.failing], [2, 'open', ['Its install is not there.']]);

  const { h: plain, change: rated } = await oneChange(t);
  const none = suiteSaying(() => 'none');
  assert.equal((await yoloPass(plain.root, { now: NOW, suite: none.suite })).length, 1);
  assert.equal(stateOf(plain, rated), 'merged');
});

test('a change that leaves fewer tests running than the default branch has waits for the user, whose rule on deleted tests lets it through', async t => {
  const { h, change } = await oneChange(t);
  const before = mainOf(h);
  const { suite, runs } = suiteSaying(({ commit: sha }) => ({ said: 'passed', passed: sha === before ? 40 : 38 }));

  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), []);
  // The default branch was never checked, so it was, to know how many ran there.
  assert.deepEqual(runs.map(sha => sha === before), [false, true]);
  const held = { why: 'it leaves fewer of its project\'s tests running: 38, where 40 ran on the default branch', setting: 'deletedTestsMayMerge' };
  assert.deepEqual([mainOf(h), stateOf(h, change), heldBy(h, change)], [before, 'branch', held]);

  // It is the user's to decide, so no day that goes by runs anything for it again.
  assert.deepEqual(await yoloPass(h.root, { now: NOW + 2 * DAY, suite }), []);
  assert.deepEqual([runs.length, stateOf(h, change)], [2, 'branch']);

  setYoloRules(h.root, null, { deletedTestsMayMerge: true });
  assert.equal((await yoloPass(h.root, { now: NOW + 2 * DAY, suite })).length, 1);
  assert.equal(stateOf(h, change), 'merged');
});

test('a fix that takes away the tests that fail is no fix: it waits for the user', async t => {
  const h = workspace(t);
  makeReady(h);
  const fix = finished(h, 'Zero the total', { item: { key: 'yolo:raise:suite:1e451a3c7000:2026-06-01' } });
  await survey(h);
  const before = mainOf(h);
  const { suite } = suiteSaying(({ commit: sha }) => (sha === before ? 'failed' : { said: 'passed', passed: 38 }));
  await checkBar(h.root, { projects: [readProject(h.root, 'api')], suite, now: NOW });

  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), []);
  assert.deepEqual([stateOf(h, fix), heldBy(h, fix).setting], ['branch', 'deletedTestsMayMerge']);
});

test('fewer tests than when the default branch was last checked is held against that branch as it stands now', async t => {
  const { h, change } = await checkedChange(t);
  // The user took five of them away since.
  commit(h.checkouts.api, 'theirs.txt', 'theirs\n');
  await survey(h);
  const before = mainOf(h);
  const { suite, runs } = suiteSaying(({ commit: sha }) => ({ said: 'passed', passed: sha === before ? 35 : 36 }));

  assert.equal((await yoloPass(h.root, { now: NOW, suite })).length, 1);
  assert.deepEqual([runs.length, stateOf(h, change)], [2, 'merged']);
});

test('a change whose tests pass with no count of them lands, as nothing says that fewer ran', async t => {
  const { h, change } = await checkedChange(t);
  const { suite, runs } = suiteSaying(() => ({ said: 'passed', passed: null, failed: null }));

  assert.equal((await yoloPass(h.root, { now: NOW, suite })).length, 1);
  assert.deepEqual([runs.length, stateOf(h, change)], [1, 'merged']);
});

test('a change to what its project\'s checks run by waits for the user, with no test run for it', async t => {
  const manifest = scripts => `${JSON.stringify({ name: 'api', scripts })}\n`;
  const scripts = { test: 'bun test', typecheck: 'tsc --noEmit' };
  const changes = {
    'changes what its project\'s checks run by: the typecheck script': { file: 'package.json', text: manifest({ ...scripts, typecheck: 'true' }) },
    'takes its project\'s checks away: Its package.json has no script that runs tests.': { file: 'package.json', text: manifest({}) },
    'changes what its project\'s checks run by: tsconfig.json': { file: 'tsconfig.json', text: '{"exclude":["src"]}\n' },
  };
  for (const [what, edit] of Object.entries(changes)) {
    const h = workspace(t);
    commit(h.checkouts.api, 'package.json', manifest(scripts));
    commit(h.checkouts.api, 'tsconfig.json', '{}\n');
    makeReady(h);
    const change = finished(h, 'Tidy up', edit);
    await survey(h);
    const before = mainOf(h);
    const { suite, runs } = suiteSaying(() => 'passed');

    assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), [], what);
    assert.deepEqual([runs, mainOf(h), stateOf(h, change)], [[], before, 'branch'], what);
    assert.deepEqual(heldBy(h, change), { why: `it ${what}`, setting: 'deletedTestsMayMerge' });

    setYoloRules(h.root, null, { deletedTestsMayMerge: true });
    assert.equal((await yoloPass(h.root, { now: NOW, suite })).length, 1, what);
  }
});

test('a suite that runs on the default branch and is none on the commit that would land keeps the change waiting, though that branch was never checked', async t => {
  const { h, change } = await oneChange(t);
  const before = mainOf(h);
  const { suite, runs } = suiteSaying(({ commit: sha }) => (sha === before ? 'passed' : 'none'));
  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), []);
  assert.deepEqual([runs, mainOf(h), stateOf(h, change)], [[before], before, 'branch']);
  assert.match(whyOf(h, change), /^Hobkin could not run its project's tests on the commit that would land/);
});

test('a suite that cannot run on the default branch either says nothing, so a change lands by its rating and the record', async t => {
  const { h, change } = await oneChange(t);
  const { suite } = suiteSaying(() => 'unknown');
  await checkBar(h.root, { projects: [readProject(h.root, 'api')], suite, now: NOW });
  assert.equal(readinessOf(h.root, 'api').ready, true, 'the readiness run\'s record stands');
  assert.equal((await yoloPass(h.root, { now: NOW, suite })).length, 1);
  assert.equal(stateOf(h, change), 'merged');

  // It ran there when a change was tried, and stopped since, so what it could not say of that change holds it no longer.
  const { h: later, change: tried } = await checkedChange(t);
  const pass = now => yoloPass(later.root, { now, suite });
  assert.deepEqual([await pass(NOW + 23 * HOUR), stateOf(later, tried)], [[], 'branch']);
  commit(later.checkouts.api, 'theirs.txt', 'theirs\n');
  await survey(later);
  await checkBar(later.root, { projects: [readProject(later.root, 'api')], suite, now: NOW + DAY });
  assert.equal((await pass(NOW + DAY)).length, 1);
  assert.equal(stateOf(later, tried), 'merged');
});

test('a test script that ends well on the default branch and badly on the change keeps it waiting, though no test in it can be counted', async t => {
  const { h, change } = await oneChange(t);
  const before = mainOf(h);
  const { suite, runs } = suiteSaying(({ commit: sha }) => ({ said: 'unknown', endedWell: sha === before }));
  const pass = now => yoloPass(h.root, { now, suite });

  assert.deepEqual([await pass(NOW), runs.length, mainOf(h), stateOf(h, change)], [[], 2, before, 'branch']);
  assert.match(whyOf(h, change), /^Hobkin could not run its project's tests on the commit that would land/);
  assert.deepEqual([await pass(NOW + HOUR), runs.length], [[], 2]);
  await pass(NOW + DAY);
  assert.deepEqual([runs.length, stateOf(h, change)], [3, 'open'], 'twice at one commit is the change\'s doing');
});

test('a test script that ends no worse on the change than on the default branch, as that branch stands now, says nothing against it', async t => {
  for (const there of [true, false]) {
    const { h, change } = await oneChange(t);
    const { suite } = suiteSaying(() => ({ said: 'unknown', endedWell: there }));
    assert.equal((await yoloPass(h.root, { now: NOW, suite })).length, 1, `the script ends ${there ? 'well' : 'badly'} on both`);
    assert.equal(stateOf(h, change), 'merged');
  }

  // It ended well there when it was last checked, and what the user added since breaks it.
  const { h, change } = await oneChange(t);
  await checkBar(h.root, { projects: [readProject(h.root, 'api')], suite: suiteSaying(() => ({ said: 'unknown', endedWell: true })).suite, now: NOW });
  commit(h.checkouts.api, 'theirs.txt', 'theirs\n');
  await survey(h);
  const { suite, runs } = suiteSaying(() => ({ said: 'unknown', endedWell: false }));
  assert.equal((await yoloPass(h.root, { now: NOW, suite })).length, 1);
  assert.deepEqual([runs.length, stateOf(h, change)], [2, 'merged']);
});

test('the tests run for as many changes of a project as may merge there in a pass, whether they pass or not', async t => {
  const h = workspace(t);
  makeReady(h);
  const changes = ['Fix login', 'Fix logout', 'Fix totals'].map(title => finished(h, title));
  await survey(h);
  const before = mainOf(h);
  const { suite, runs } = suiteSaying(({ commit: sha }) => (sha === before ? 'passed' : 'failed'));
  const tried = () => changes.filter(change => itemOf(h, change).yoloCheck).length;

  await yoloPass(h.root, { now: NOW, suite });
  assert.equal(tried(), 1);
  await yoloPass(h.root, { now: NOW, suite });
  assert.equal(tried(), 2, 'the next one gets its run on the next pass');

  setYoloRules(h.root, null, { mergesAPass: 5 });
  const more = finished(h, 'Fix signup');
  await survey(h);
  await yoloPass(h.root, { now: NOW, suite });
  assert.equal(tried(), 3);
  assert.ok(itemOf(h, more).yoloCheck);
  assert.equal(runs.filter(sha => sha !== before).length, 4);
});

test('while the default branch fails its tests, the change filed to fix them is tried first, and it lands on a project that is not ready', async t => {
  const h = workspace(t);
  makeReady(h);
  const other = finished(h, 'Raise coverage', { item: { key: 'yolo:raise:coverage:2026-06-01' } });
  const fix = finished(h, 'Zero the total', { item: { key: 'yolo:raise:suite:1e451a3c7000' } });
  const ordinary = finished(h, 'Fix login');
  await survey(h);
  const mends = `${fix.branch.replaceAll('/', '-')}.txt`;
  const { suite, runs } = suiteSaying(({ commit: sha }) => (holds(h, sha, mends) ? 'passed' : 'failed'));
  await checkBar(h.root, { projects: [readProject(h.root, 'api')], suite, now: NOW });
  assert.equal(readinessOf(h.root, 'api').ready, false);

  const handed = [];
  const [merged, ...rest] = await yoloPass(h.root, { now: NOW, suite, handOff: job => handed.push(job) });

  assert.deepEqual([merged.item, rest], [fix.id, []]);
  assert.equal(runs.length, 2);
  assert.deepEqual([stateOf(h, other), stateOf(h, ordinary)], ['branch', 'branch']);
  // It makes the project ready, and nothing was deployed before it was.
  assert.deepEqual([readinessOf(h.root, 'api').ready, merged.deploy, handed], [true, 'not handed on', []]);
});

test('a fix of the failing tests that leaves some failing goes back to its agent with those, though the default branch fails too', async t => {
  const h = workspace(t);
  makeReady(h);
  const fix = finished(h, 'Zero the total', { item: { key: 'yolo:raise:suite:1e451a3c7000:2026-06-01' } });
  await survey(h);
  const { suite } = suiteSaying(() => 'failed');
  await checkBar(h.root, { projects: [readProject(h.root, 'api')], suite, now: NOW });

  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), []);
  const { state, raiseAsked } = itemOf(h, fix);
  assert.deepEqual([state, raiseAsked?.failing], ['open', ['refunds', 'totals']]);
});

test('Hobkin closing ends the run, and nothing is written of it', async t => {
  // In the change's own run, and in the default branch's where that one was never checked.
  for (const [start, closesIn] of [[checkedChange, 1], [oneChange, 2]]) {
    const { h, change } = await start(t);
    const known = readBar(h.root, 'api');
    const closing = new AbortController();
    let run = 0;
    const { suite } = suiteSaying(() => {
      run += 1;
      if (run === closesIn) closing.abort();
      return 'failed';
    });
    assert.deepEqual(await yoloPass(h.root, { now: NOW, suite, signal: closing.signal }), []);
    assert.deepEqual([run, stateOf(h, change), itemOf(h, change).yoloCheck, readBar(h.root, 'api')], [closesIn, 'branch', undefined, known]);
  }
});

test('a commit YOLO mode checked never lands for an item still in the queue: only the proof lane lands a part of unfinished work', async t => {
  const { h, change } = await oneChange(t);
  const repo = h.checkouts.api;
  const tip = mainOf(h);
  const target = await mergeCandidate({ repo, tip, head: change.head, message: 'Merge: Fix login' });
  updateItem(h.root, 'api', change.id, { state: 'open' }, NOW);
  await assert.rejects(mergeItem(h.root, 'api', change.id, { route: 'yolo', head: change.head, checked: { tip, target }, now: NOW }), /is open, so there is no local branch to merge/);
  assert.equal(mainOf(h), tip);
});
