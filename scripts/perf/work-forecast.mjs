// From the candidate: bun scripts/perf/work-forecast.mjs /path/to/unchanged/hobkin-app
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { forecastAndOutlook } from '../../packages/hobkin/src/cli/work/forecast.mjs';
import { planWork } from '../../packages/hobkin/src/cli/work/plan.mjs';
import { recordSignals } from '../../packages/hobkin/src/cli/work/signals.mjs';
import { chooseProject, paths, writeMode, writeState } from '../../packages/hobkin/src/cli/work/store.mjs';

if (!process.argv[2]) throw Error('Pass a checkout of the baseline revision.');
const { forecastAndOutlook: baseline } = await import(pathToFileURL(resolve(process.argv[2], 'packages/hobkin/src/cli/work/forecast.mjs')));
const now = new Date(2026, 5, 1, 8).getTime(); // Eight-hour forecast and a second play to midnight.
const at = new Date(now).toISOString();
const seen = { command: 'status', saw: 'ok' };
for (const projects of [1, 20]) for (const launches of [1, 1000]) {
  const root = mkdtempSync(join(tmpdir(), 'work-forecast-'));
  try {
    writeMode(root, { enabled: true, machinesLook: false });
    for (let i = 0; i < projects; i++) {
      const slug = `project-${i}`;
      chooseProject(root, `/repos/${slug}`, 'casual', now);
      const files = paths(root, slug);
      mkdirSync(files.directory, { recursive: true });
      writeFileSync(files.project, '# Project\n');
      writeState(root, slug, { lastLensAt: at, lastIdeasAt: at, lastSignalsAt: at });
      recordSignals(root, slug, { type: 'service', deploy: seen, logs: seen }, now);
      const rows = Array.from({ length: launches }, (_, j) => JSON.stringify({ item: `launch-${j}`, stage: j === launches - 1 ? 'pushed' : 'closed', pushedAt: at, updatedAt: at }));
      writeFileSync(files.launches, rows.join('\n') + '\n');
    }
    const plan = planWork(root, { now });
    const expected = baseline(root, plan, { now });
    assert.ok(expected.forecast.jobs > 0);
    const methods = { baseline, candidate: forecastAndOutlook };
    const times = { baseline: [], candidate: [] };
    for (let i = -2; i < 20; i++) {
      const order = Object.entries(methods);
      for (const [name, run] of i % 2 ? order.reverse() : order) {
        const start = performance.now();
        const output = run(root, plan, { now });
        const elapsed = performance.now() - start;
        assert.deepEqual(output, expected);
        if (i >= 0) times[name].push(elapsed);
      }
    }
    for (const [name, ms] of Object.entries(times)) {
      ms.sort((a, b) => a - b);
      console.log({ projects, launches, name, p50: +ms[9].toFixed(2), p95: +ms[18].toFixed(2) });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}
