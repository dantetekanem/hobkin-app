import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slotBinding, reviewTiers, tierBinding, tierNames, slotRoles } from '../src/cli/tiers.mjs';
import { parseTeamsSlotArgs, runTeamsSlotRequest, validTeamsSlotRequest } from '../src/cli/teams-slot-control.mjs';

const config = () => ({ main: { model: 'fixture/chat', effort: 'medium' }, background: { model: 'fixture/checks', effort: 'low' }, slots: {} });
function owner(initial = config()) {
  let saved = structuredClone(initial), changes = 0;
  const readTiers = () => ({
    lead: saved.main,
    tiers: Object.fromEntries(tierNames.map(tier => [tier, tierBinding(saved, tier)])),
    review: reviewTiers(saved),
    slots: Object.fromEntries(tierNames.map(tier => [tier, Object.fromEntries(slotRoles.map(role => {
      const binding = slotBinding(saved, tier, role);
      return [role, { ...binding, runs: binding.engine === 'pi', ...(binding.engine === 'claude' ? { needs: 'process transport unavailable' } : {}) }];
    }))])),
  });
  return {
    readTiers,
    get changes() { return changes; },
    async applyGuardedTiers(change, expected, check) {
      check(readTiers(), expected);
      const entries = Object.entries(change.slots ?? {});
      for (const [tier, pair] of entries) for (const [role, binding] of Object.entries(pair)) {
        saved.slots[tier] ??= {};
        if (binding === null) delete saved.slots[tier][role];
        else saved.slots[tier][role] = binding;
      }
      if (change.review) saved.review = { ...reviewTiers(saved), ...change.review };
      changes++;
      return readTiers();
    },
  };
}
const request = text => parseTeamsSlotArgs(text.split(' ')).request;
const inspect = native => runTeamsSlotRequest(request('slots show'), native);

test('closed grammar enforces binding and version, rejects unknown keys, bad engines and duplicate flags', async () => {
  const read = request('slots show fast read');
  assert.equal(read.kind, 'slots.show');
  const { version } = await inspect(owner());
  const change = request(`slots set fast read --engine claude --model haiku --effort low --version ${version}`);
  assert.equal(validTeamsSlotRequest(change), true);
  assert.equal(validTeamsSlotRequest({ ...change, command: 'untrusted' }), false);
  for (const words of [
    'slots set fast read --engine external --model mine --effort low',
    `slots set fast write --engine claude --model haiku --effort off --version ${version}`,
    `slots follow fast read --version ${version} --version ${version}`,
    `slots follow fast read --version ${version} --to read`,
    'role set other mid', 'slots show fast typo', 'role set quick max',
  ]) assert.throws(() => request(words));
});

test('explicit Reads inherit into Writes; an explicit Write wins; slot reset restores follow tier/Reads', async () => {
  const initial = config();
  initial.slots.fast = { read: { engine: 'claude', model: 'opus', effort: 'high' } };
  const native = owner(initial);
  let state = await inspect(native);
  assert.equal(state.slots.fast.write.follows, 'read');
  assert.equal(state.slots.fast.write.engine, 'claude');
  assert.equal(state.slots.fast.write.runs, false);
  assert.equal(state.slots.high.read.follows, 'tier');
  state = await runTeamsSlotRequest(request(`slots set fast write --engine pi --model fixture/child --effort medium --version ${state.version}`), native);
  assert.equal(state.status, 'saved');
  assert.equal(state.slots.fast.write.follows, null);
  assert.equal(state.slots.fast.write.model, 'fixture/child');
  state = await runTeamsSlotRequest(request(`slots follow fast write --version ${state.version}`), native);
  assert.equal(state.status, 'saved');
  assert.equal(state.slots.fast.write.follows, 'read');
  assert.equal(state.slots.fast.write.model, 'opus');
  state = await runTeamsSlotRequest(request(`slots follow fast read --version ${state.version}`), native);
  assert.equal(state.slots.fast.write.follows, 'tier');
  assert.equal(state.slots.fast.write.model, 'fixture/checks');
});

test('roles are independent of child slots; stale and unguarded writes do not proceed', async () => {
  const native = owner();
  const first = await runTeamsSlotRequest(request('role show'), native);
  assert.equal(first.review.reviewer.tier, 'high');
  assert.equal(first.review.quick.tier, 'fast');
  const after = await runTeamsSlotRequest(request(`role set quick mid --version ${first.version}`), native);
  assert.equal(after.review.quick.tier, 'mid');
  assert.equal(after.review.reviewer.tier, 'high');
  const stale = await runTeamsSlotRequest(request(`role set reviewer mid --version ${first.version}`), native);
  assert.equal(stale.status, 'stale');
  assert.equal(native.changes, 1);
  const handoff = await runTeamsSlotRequest(request(`role set reviewer mid --version ${after.version}`), { readTiers: native.readTiers, applyTiers: () => { throw Error('unguarded writer called'); } });
  assert.equal(handoff.status, 'handoff');
});
