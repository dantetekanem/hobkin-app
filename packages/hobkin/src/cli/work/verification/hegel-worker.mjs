import { readFileSync, writeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  createRunner,
  Database,
  HealthCheck,
  NondeterminismStrictness,
  Verbosity,
} from './hegel/dist/runnerCore.js';
import { loadWasm } from './hegel/dist/browser/load-wasm.js';
import { browserRuntime } from './hegel/dist/browser/runtime.js';
import { EngineError } from './hegel/dist/engine.js';
import { FlakyError, RunError } from './hegel/dist/errors.js';
import * as gs from './hegel/dist/generators/index.js';

const configPath = process.argv[2];
process.argv.length = 2;
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const { nonce } = config;

let emitted = false;
function emitAndExit(payload) {
  if (emitted) return;
  emitted = true;
  try {
    writeSync(3, `${JSON.stringify({ nonce, ...payload })}\n`);
  } catch {
    process.exit(2);
  }
  process.exit(0);
}

process.on('uncaughtException', err => {
  const message = err instanceof Error ? err.message : String(err);
  emitAndExit({ kind: 'error', reason: `Uncaught adapter error: ${message}` });
});

process.on('unhandledRejection', reason => {
  const message = reason instanceof Error ? reason.message : String(reason);
  emitAndExit({ kind: 'error', reason: `Unhandled adapter rejection: ${message}` });
});

class PropertyViolation extends Error {
  constructor(trace) {
    super('Property returned false');
    this.name = 'PropertyViolation';
    this.trace = trace;
  }
}

class AdapterFault extends EngineError {
  constructor(message) {
    super(message);
    this.name = 'AdapterFault';
  }
}

async function main() {
  let mod;
  try {
    mod = await import(pathToFileURL(config.adapterPath).href);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emitAndExit({ kind: 'error', reason: `Adapter failed to load: ${message}` });
    return;
  }

  const adapter = typeof mod?.default === 'function'
    ? mod.default
    : mod?.default?.__esModule && typeof mod.default.default === 'function'
      ? mod.default.default
      : null;
  if (typeof adapter !== 'function') {
    emitAndExit({ kind: 'error', reason: 'Hegel adapter must export a default function.' });
    return;
  }

  async function invokeAdapter(sequence) {
    let outcome;
    try {
      outcome = await adapter([...sequence]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new AdapterFault(`Adapter threw during execution: ${message}`);
    }
    if (typeof outcome !== 'boolean') {
      throw new AdapterFault(`Adapter must return a boolean, got ${outcome === null ? 'null' : typeof outcome}.`);
    }
    return outcome;
  }

  if (config.mode === 'replay') {
    const sequence = [...config.replay];
    try {
      const ok = await invokeAdapter(sequence);
      if (ok === true) {
        emitAndExit({ kind: 'passed', cases: 1 });
      } else {
        emitAndExit({ kind: 'violated', trace: sequence, cases: 1 });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      emitAndExit({ kind: 'error', reason: message, cases: 1 });
    }
    return;
  }

  const wasmBytes = readFileSync(new URL('./hegel/dist/browser/libhegel-wasm32-unknown-unknown.wasm', import.meta.url));
  const wasmBuffer = wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength);
  const engine = await loadWasm(wasmBuffer);
  const runtime = { ...browserRuntime(engine), output: () => {} };
  const runner = createRunner(runtime);

  let evaluatedCases = 0;
  const settings = {
    profile: 'base',
    testCases: config.cases,
    database: Database.disabled,
    printBlob: false,
    verbosity: Verbosity.Quiet,
    stopOnFirstFailure: true,
    reportMultipleFailures: false,
    nondeterminismStrictness: NondeterminismStrictness.Error,
    suppressHealthCheck: [HealthCheck.TooSlow],
    ...(config.seed !== null && config.seed !== undefined
      ? { seed: BigInt(config.seed), derandomize: false }
      : { derandomize: true }),
  };

  try {
    await new runner.Hegel(async tc => {
      const generated = tc.draw(
        gs.arrays(gs.sampledFrom(config.actions), { minSize: 0, maxSize: config.steps }),
        'actions',
      );
      const snapshot = [...generated];
      evaluatedCases += 1;
      const ok = await invokeAdapter(snapshot);
      if (ok === false) {
        throw new PropertyViolation(snapshot);
      }
    })
      .databaseKey(`${config.ruleId}:${config.head}`)
      .settings(settings)
      .run();

    emitAndExit({ kind: 'passed', cases: evaluatedCases });
  } catch (err) {
    if (err instanceof PropertyViolation) {
      emitAndExit({ kind: 'candidate_violation', trace: err.trace, cases: evaluatedCases });
      return;
    }
    if (err instanceof AdapterFault) {
      emitAndExit({ kind: 'error', reason: err.message, cases: evaluatedCases });
      return;
    }
    if (err instanceof FlakyError) {
      emitAndExit({ kind: 'error', reason: 'Adapter behaved nondeterministically during property check.', cases: evaluatedCases });
      return;
    }
    if (err instanceof RunError || err instanceof EngineError) {
      emitAndExit({ kind: 'error', reason: err.message, cases: evaluatedCases });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    emitAndExit({ kind: 'error', reason: `Hegel property check failed: ${message}`, cases: evaluatedCases });
  }
}

await main();
