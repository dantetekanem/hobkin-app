import test from 'node:test';
import assert from 'node:assert/strict';
import { JobActivity } from '../src/cli/job-activity.mjs';

// pi-autoresearch's results as its tools return them (`extensions/pi-autoresearch/index.ts`, 2.0.0 and 1.9.0), so the
// window can draw its rows as pi-autoresearch draws them (080-autoresearch).
const run = (status, metric, description, extra = {}) => ({
  commit: status === 'keep' ? 'a1b2c3d' : '', metric, metrics: {}, status, description, timestamp: 1, segment: 0, confidence: null, ...extra,
});
const state = results => ({
  results, bestMetric: results.find(result => result.status === 'keep')?.metric ?? null, bestDirection: 'lower',
  metricName: 'total_ms', metricUnit: 'ms', secondaryMetrics: [{ name: 'heap_mb', unit: 'mb' }], name: 'Faster sort',
  currentSegment: 0, maxExperiments: null, confidence: 2.4,
});
const timing = { loopSeconds: 422, runSeconds: 32, checksSeconds: 10, spans: [{ name: 'run_experiment', startedAt: 1, endedAt: 2, source: 'automatic' }], longest: { name: 'agent/other', seconds: 380 } };
const runDetails = (extra = {}) => ({
  command: './.auto/measure.sh', exitCode: 0, durationSeconds: 31.6, passed: true, crashed: false, timedOut: false,
  tailOutput: 'METRIC total_ms=33.5', checksPass: true, checksTimedOut: false, checksOutput: '', checksDuration: 9.7,
  parsedMetrics: { total_ms: 33.5 }, parsedPrimary: 33.5, metricName: 'total_ms', metricUnit: 'ms', timing, ...extra,
});

/** The feed's entry for one call of `name` that started and then took each of `events`. */
function fed(name, events) {
  const feed = new JobActivity();
  feed.accept({ type: 'tool_execution_start', toolCallId: 'x', toolName: name, args: { description: 'Use insertion sort for short runs' } });
  for (const event of events) feed.accept({ toolCallId: 'x', toolName: name, ...event });
  return feed.snapshot()[0];
}

/** The feed's entry for a call of `name` that ended with these details and words. */
const ended = (name, details, content = []) => fed(name, [{ type: 'tool_execution_end', isError: false, result: { content, details } }]);

test("a 2.0 run_experiment keeps the run's facts for its row, and none of the session's state", () => {
  const kept = run('keep', 33.5, 'Use insertion sort for short runs', { asi: { revisits_run: 3, hypothesis: 'Short runs dominate' } });
  const results = [run('keep', 40.7, 'baseline'), run('discard', 41.2, 'Unroll the loop'), run('crash', 0, 'Parallel merge'), kept];
  const details = runDetails({ logged: true, experiment: kept, state: state(results), fullOutputPath: '/tmp/out.log' });

  const entry = ended('run_experiment', details, [{ type: 'text', text: '✅ KEEP #4: Use insertion sort for short runs' }]);

  assert.deepEqual(entry.experiment, {
    run: 4, status: 'keep', description: 'Use insertion sort for short runs', metric: 33.5, metricName: 'total_ms', metricUnit: 'ms', best: 33.5,
    wall: 31.6, checks: { state: 'passed', seconds: 9.7 }, revisits: 3, logged: true,
    timing: { loop: 422, run: 32, checks: 10, longest: { name: 'agent/other', seconds: 380 } }, tail: 'METRIC total_ms=33.5',
  });
  assert.doesNotMatch(JSON.stringify(entry), /Unroll the loop|Short runs dominate|out\.log/, 'never the other runs, its notes or where its output is');
});

test('2.2 experiment_run retains the same bounded facts as 2.0', () => {
  const kept = run('keep', 33.5, 'baseline');
  const details = runDetails({ logged: true, experiment: kept, state: state([kept]) });
  assert.deepEqual(ended('experiment_run', details).experiment, ended('run_experiment', details).experiment);
});

test("2.3 and 2.4's experiment retains the same bounded facts as 2.0", () => {
  const kept = run('keep', 33.5, 'baseline');
  const details = runDetails({ logged: true, experiment: kept, state: state([kept]) });
  assert.deepEqual(ended('experiment', details).experiment, ended('run_experiment', details).experiment);
});

test('a crash keeps the end of what it printed, a failed check what the check printed, and a missing METRIC line says so', () => {
  const printed = Array.from({ length: 400 }, (_, line) => `line ${line}`).join('\n');
  const crash = ended('run_experiment', runDetails({
    exitCode: 1, passed: false, crashed: true, checksPass: null, tailOutput: printed, logged: true,
    experiment: run('crash', 0, 'Parallel merge'), state: state([run('keep', 40.7, 'baseline'), run('crash', 0, 'Parallel merge')]),
  })).experiment;
  assert.deepEqual([crash.status, crash.run, 'metric' in crash, crash.best], ['crash', 2, false, 40.7]);
  assert.ok(crash.tail.length <= 2000 && crash.tail.endsWith('line 399'), 'the end of it, bounded');

  const checks = ended('run_experiment', runDetails({
    checksPass: false, checksOutput: 'FAIL sort.test.ts\n1 failed', logged: true,
    experiment: run('checks_failed', 30.1, 'Skip the stable pass'), state: state([run('keep', 40.7, 'baseline'), run('checks_failed', 30.1, 'Skip the stable pass')]),
  })).experiment;
  assert.deepEqual([checks.status, checks.checks, checks.tail], ['checks_failed', { state: 'failed', seconds: 9.7 }, 'FAIL sort.test.ts\n1 failed']);

  const timedOut = ended('run_experiment', runDetails({ checksPass: null, checksTimedOut: true, checksOutput: 'still running', logged: true, experiment: run('checks_failed', 30.1, 'x'), state: state([run('checks_failed', 30.1, 'x')]) })).experiment;
  assert.deepEqual([timedOut.checks, timedOut.tail], [{ state: 'timeout', seconds: 9.7 }, 'still running']);

  const incompatible = ended('run_experiment', runDetails({
    passed: false, parsedPrimary: null, tailOutput: 'done in 33ms', logged: false, incompatibleOutput: true,
  })).experiment;
  assert.deepEqual([incompatible.incompatible, incompatible.logged, incompatible.metricName, incompatible.tail], [true, false, 'total_ms', 'done in 33ms']);
});

test('while it runs, the row has how long so far; a 1.9 run and log keep what 1.9 draws', () => {
  const running = fed('run_experiment', [{ type: 'tool_execution_update', partialResult: { content: [{ type: 'text', text: 'building…' }], details: { phase: 'running', elapsed: '12s', fullOutputPath: '/tmp/x' } } }]);
  assert.deepEqual([running.state, running.experiment, running.output], ['running', { elapsed: '12s' }, 'building…']);

  // 1.9: run_experiment only runs, and log_experiment logs.
  const ran = ended('run_experiment', runDetails({ exitCode: 2, passed: false, crashed: true, checksPass: null, parsedPrimary: null })).experiment;
  assert.deepEqual([ran.crashed, ran.exitCode, ran.timedOut, ran.wall, 'parsed' in ran, 'logged' in ran], [true, 2, false, 31.6, false, false]);
  const parsed = ended('run_experiment', runDetails()).experiment;
  assert.equal(parsed.parsed, 33.5);

  const logged = run('keep', 33.5, 'Use insertion sort', { metrics: { heap_mb: 12.5, pass: 'yes' } });
  const log = ended('log_experiment', { experiment: logged, state: state([run('keep', 40.7, 'baseline'), logged]), wallClockSeconds: 31.6 }).experiment;
  assert.deepEqual(log, { run: 2, status: 'keep', description: 'Use insertion sort', metric: 33.5, metricName: 'total_ms', metricUnit: 'ms', best: 33.5, wall: 31.6, secondary: [{ name: 'heap_mb', value: 12.5, unit: 'mb' }] });

  // init_experiment, and anything else, keeps nothing but its words.
  assert.equal('experiment' in ended('init_experiment', { state: state([]) }, [{ type: 'text', text: 'Initialized' }]), false);
  assert.equal('experiment' in ended('bash', runDetails({ logged: true, experiment: logged, state: state([logged]) })), false);
});

test("a best metric follows the session's direction and segment, and malformed details keep nothing", () => {
  const higher = { ...state([run('keep', 70, 'baseline', { segment: 0 }), run('keep', 90, 'old segment', { segment: 0 }), run('keep', 72, 'new baseline', { segment: 1 }), run('keep', 80, 'better', { segment: 1 }), run('discard', 95, 'worse', { segment: 1 })]), bestDirection: 'higher', currentSegment: 1 };
  const facts = ended('run_experiment', runDetails({ logged: true, experiment: run('keep', 80, 'better', { segment: 1 }), state: higher })).experiment;
  assert.equal(facts.best, 80, 'the best kept run of the current segment, the highest when higher is better');

  for (const details of [null, 'text', [], { experiment: { status: 'won' }, state: { results: 'all' } }]) {
    const entry = ended('run_experiment', details);
    assert.equal('experiment' in entry, false, JSON.stringify(details));
  }
});
