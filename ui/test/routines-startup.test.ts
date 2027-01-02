import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

const storeUrl = new URL('../src/features/routines/store.ts', import.meta.url).href
const hostClientUrl = new URL('../src/lib/host/client.ts', import.meta.url).href
const hostDataUrl = new URL('../src/features/routines/host-data.ts', import.meta.url).href
const sampleUrl = new URL('../src/features/routines/sample.ts', import.meta.url).href

function checkStartup(native: boolean): void {
  const setup = native ? "Object.defineProperty(globalThis, 'window', { value: { __TAURI_INTERNALS__: {} } });" : ''
  const assertions = native
    ? `const { hostStore } = await import(${JSON.stringify(hostClientUrl)}); const { routinesFromHost } = await import(${JSON.stringify(hostDataUrl)}); assert.deepEqual(state.data, routinesFromHost(hostStore.getState().snapshot, [])); assert.deepEqual(state.data.running, {}); assert.equal(timeoutCalls, 0); assert.deepEqual(intervals, [60000]);`
    : `const { buildSample } = await import(${JSON.stringify(sampleUrl)}); assert.deepEqual(state.data, buildSample(Date.now(), VIEW_ZONE)); assert.deepEqual(Object.keys(state.data.running), ['dependency-watch']); assert.equal(timeoutCalls, 1); assert.deepEqual(intervals, [60000, 15000]);`
  const script = `
    import assert from 'node:assert/strict';
    import { mock } from 'node:test';
    ${setup}
    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
    const realTimeout = globalThis.setTimeout;
    const realInterval = globalThis.setInterval;
    let timeoutCalls = 0;
    const intervals = [];
    globalThis.setTimeout = ((...args) => { timeoutCalls += 1; return realTimeout(...args); });
    globalThis.setInterval = ((fn, ms, ...rest) => { intervals.push(ms); return realInterval(fn, ms, ...rest); });
    const { useRoutines, VIEW_ZONE } = await import(${JSON.stringify(storeUrl)});
    const state = useRoutines.getState();
    assert.equal(state.sample, ${native ? 'null' : "'full'"});
    ${assertions}
    mock.timers.reset();
  `
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}

test('native pre-hello avoids demo work; browser startup builds the usual sample once', () => {
  checkStartup(true)
  checkStartup(false)
})
