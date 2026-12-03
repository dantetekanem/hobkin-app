// The local link runs this fixture as an actual worker process. Only model admission and the provider stream are synthetic;
// the worker's store, checkout, detached runner, SDK tool calls and persistent JSONL are the production implementations.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { encodeReply, readRequest } from '../../src/cli/pool/protocol.mjs';
import { readConfig } from '../../src/cli/pool/worker-home.mjs';
import { answerOp } from '../../src/cli/pool/worker-ops.mjs';
import { runJob } from '../../src/cli/pool/worker-runner.mjs';

const [action, id] = process.argv.slice(2), home = process.argv.at(-1);
if (action === 'op') {
  const { header, source, refused } = await readRequest(process.stdin);
  const config = readConfig(home);
  let joined;
  const result = refused ?? await answerOp(header, source, { home, config, uid: 1000, checkModel: async () => true,
    launchRunner(_, jobId) {
      const runner = spawn(process.execPath, [import.meta.filename, 'run', jobId, '--home', home], { detached: true, stdio: 'ignore' });
      joined = once(runner, 'close');
      return runner.pid;
    } });
  // Deterministic fixture completion without polling. A real accept replies before its detached runner exits.
  if (joined) await joined;
  process.stdout.write(encodeReply({ ...result, worker: { id: config.workerId, name: config.name } }));
} else if (action === 'run') {
  const runtime = await ModelRuntime.create({ authPath: join(home, 'fixture-auth.json'), modelsPath: null, refreshOnCreate: false });
  await runtime.setRuntimeApiKey('openai', 'synthetic');
  runtime.streamSimple = (model, { messages }) => {
    const last = messages.at(-1), first = messages.find(m => m.role === 'user');
    const word = JSON.stringify(first.content).match(/remember (\w+)/)?.[1];
    let part;
    if (JSON.stringify(first.content).includes('Inspect the handoff sample.')) {
      part = { type: 'text', text: 'I need its committed files.\n```hobkin-project\n{"project":"sample","task":"Please remember amber."}\n```' };
    } else if (!word) part = { type: 'text', text: `Leaf runner ${process.pid} completed its delegated task.` };
    else if (last.role === 'user') {
      const continuing = messages.some(m => m.role === 'assistant');
      part = { type: 'toolCall', name: continuing ? 'workspace_read' : 'workspace_write', id: `call-${process.pid}`,
        arguments: continuing ? { path: 'kept.txt' } : { path: 'kept.txt', content: word } };
    } else if (last.toolName === 'workspace_write') part = { type: 'text', text: `Saved ${word} on worker pid ${process.pid}.` };
    else {
      if (!JSON.stringify(messages).includes(`Saved ${word} on worker pid`) || last.content?.[0]?.text !== word) throw Error('History or uncommitted workspace missing.');
      part = { type: 'text', text: `I recalled ${word} and read it from the first turn’s file; worker pid ${process.pid}.` };
    }
    const stream = createAssistantMessageEventStream();
    const message = { role: 'assistant', provider: model.provider, model: model.id, api: model.api, content: [part],
      timestamp: Date.now(), stopReason: part.type === 'toolCall' ? 'toolUse' : 'stop',
      usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    stream.push({ type: 'done', reason: message.stopReason, message }); stream.end(); return stream;
  };
  await runJob(home, id, { modelRuntime: runtime });
}
