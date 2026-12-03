// Stand-in for the subscription at the RPC boundary. The production classifier, flags and catalog are used unchanged.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const flags = process.argv.slice(2);
for (const flag of ['--no-tools', '--no-mcp', '--no-extensions', '--no-context-files']) assert.ok(flags.includes(flag));
const send = body => process.stdout.write(JSON.stringify(body) + '\n');
for await (const line of createInterface({ input: process.stdin })) {
  const { type, id, message } = JSON.parse(line);
  const data = type === 'get_state' ? { model: { provider: 'openai', id: 'gpt-4.1' }, sessionId: 'fast-fixture', thinkingLevel: 'off' }
    : type === 'get_session_stats' ? { sessionId: 'fast-fixture', cost: 0 } : {};
  send({ type: 'response', id, command: type, success: true, data });
  if (type !== 'prompt') continue;
  const input = JSON.parse(message);
  assert.deepEqual(input.projects, [{ id: 'atlas', label: 'Atlas' }]);
  appendFileSync(process.env.ROUTE_LOG, JSON.stringify(input.text) + '\n');
  const intent = input.text.includes('Atlas')
    ? { kind: 'work', tier: 'mid', projectIds: ['atlas'], scratch: false, testing: false }
    : { kind: 'answer', text: 'Four.' };
  send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(intent) }] } });
  send({ type: 'agent_settled' });
}
