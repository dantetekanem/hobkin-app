import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewTiers, tierBinding, tierNames, validateReview, validateSlots, validateTiers } from '../src/cli/tiers.mjs';

const config = {
  main: { cwd: '/work', model: 'anthropic/chat', effort: 'high' },
  background: { harness: 'pi', model: 'anthropic/checks', effort: 'low' },
};

test('a tier that is set runs on its own model and effort', () => {
  const tiers = { mid: { model: 'anthropic/sonnet', effort: 'medium' }, max: { model: 'anthropic/opus', effort: 'xhigh' } };
  assert.deepEqual(tierBinding({ ...config, tiers }, 'mid'), { tier: 'mid', model: 'anthropic/sonnet', effort: 'medium', follows: null });
  assert.deepEqual(tierBinding({ ...config, tiers }, 'max'), { tier: 'max', model: 'anthropic/opus', effort: 'xhigh', follows: null });
});

test('a tier that is not set follows the checks model when it is fast, and the chat model for work that writes code', () => {
  assert.deepEqual(tierBinding(config, 'fast'), { tier: 'fast', model: 'anthropic/checks', effort: 'low', follows: 'background' });
  for (const tier of ['mid', 'high', 'max']) {
    assert.deepEqual(tierBinding({ ...config, tiers: { fast: { model: 'p/quick', effort: 'low' }, [tier]: null } }, tier), { tier, model: 'anthropic/chat', effort: 'high', follows: 'main' });
  }
});

test('a job that names no tier, or one hobkin does not have, is ordinary work: mid', () => {
  assert.equal(tierBinding(config).tier, 'mid');
  assert.equal(tierBinding(config, 'huge').tier, 'mid');
  assert.deepEqual(tierNames, ['fast', 'mid', 'high', 'max']);
});

test('tiers in the configuration are a model and an effort for each name hobkin has, and nothing else', () => {
  assert.equal(validateTiers(undefined), undefined);
  const tiers = { fast: { model: 'p/quick', effort: 'low' }, high: null };
  assert.equal(validateTiers(tiers), tiers);
  // Every level Pi itself takes is a level a tier can have, `max` included (the user, 2026-11-13).
  for (const effort of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) assert.ok(validateTiers({ max: { model: 'p/deep', effort } }));
  assert.throws(() => validateTiers({ huge: { model: 'p/x', effort: 'low' } }), /tier must be one of fast, mid, high, max/);
  assert.throws(() => validateTiers({ fast: { model: 'p/x', effort: 'extreme' } }), /effort/);
  assert.throws(() => validateTiers({ fast: { effort: 'low' } }), /model/);
  assert.throws(() => validateTiers([]), /tiers/);
});

test('a change review uses two tiers, the Reviewer on high and Quick on fast until the user names others', () => {
  assert.deepEqual(reviewTiers(config), { reviewer: 'high', quick: 'fast' });
  assert.deepEqual(reviewTiers({ ...config, review: { reviewer: 'max' } }), { reviewer: 'max', quick: 'fast' });
  assert.equal(validateReview(undefined), undefined);
  assert.throws(() => validateReview({ reviewer: 'huge' }), /tier must be one of/);
  assert.throws(() => validateReview({ checker: 'fast' }), /review names a tier for reviewer and quick/);
  assert.throws(() => validateReview('high'), /review names a tier for reviewer and quick/);
});

test('slot validation names the exact field and its legal values; child choices never alter a run binding', () => {
  const binding = { engine: 'claude', model: 'haiku', effort: 'low' };
  const slots = { fast: { read: binding }, max: { write: { engine: 'pi', model: 'custom/key', effort: 'off' } } };
  validateSlots(slots);
  for (const tier of tierNames) assert.deepEqual(tierBinding({ ...config, slots }, tier), tierBinding(config, tier));
  const cases = [
    [{ engine: 'external' }, /slots.fast.read.engine must be pi, claude or agy/],
    [{ model: 'pinned-haiku' }, /slots.fast.read.model must be one of default, opus, sonnet, haiku, fable/],
    [{ effort: 'off' }, /slots.fast.read.effort must be one of low, medium, high, xhigh, max/],
    [{ engine: 'pi' }, /slots.fast.read.model needs a model as provider\/model/],
    [{ engine: 'pi', model: 'p/work', effort: 'extra' }, /slots.fast.read.effort must be one of off, minimal, low, medium, high, xhigh, max/],
    [{ harness: 'anything' }, /slots.fast.read.harness must be one of engine, model, effort/],
  ];
  for (const [change, reason] of cases) assert.throws(() => validateSlots({ fast: { read: { ...binding, ...change } } }), reason);
  assert.throws(() => validateSlots({ x: {} }), /slots.x.*fast, mid, high, max/);
  assert.throws(() => validateSlots({ fast: { review: binding } }), /slots.fast.review must be read or write/);
  assert.throws(() => validateSlots({ fast: { read: null } }), /slots.fast.read.engine/);
});
