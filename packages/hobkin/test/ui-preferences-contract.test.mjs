import { describe, expect, test } from 'bun:test';
import { SETTINGS_KEYS, DEFAULT_SOUND_QUIET_HOURS, ANIMATION_IDLE } from '../../../shared/protocol/ui-settings.ts';
import { PREFERENCE_SCHEMA_VERSION, PREFERENCE_SCHEMA, PREFERENCE_UNSUPPORTED, getPreferenceSchema, isPreference, isSavedPreference, parsePreference, parseVisualPreference } from '../src/cli/ui-preferences-contract.mjs';

describe('typed durable window preference contract', () => {
  test('all durable root keys are classified and every schema path is fixed', () => {
    const roots = new Set([...Object.values(PREFERENCE_SCHEMA).map(s => s.path[0]), ...Object.keys(PREFERENCE_UNSUPPORTED)]);
    expect([...roots].sort()).toEqual([...SETTINGS_KEYS].sort());
    expect(PREFERENCE_SCHEMA_VERSION).toBe(1);
    for (const [key, schema] of Object.entries(PREFERENCE_SCHEMA)) {
      expect(schema.path.join('.')).toBe(key);
      expect(Object.isFrozen(schema)).toBe(true);
      expect(Object.isFrozen(schema.path)).toBe(true);
      if (schema.default !== null) {
        expect(isPreference(key, schema.default)).toBe(true);
        expect(parsePreference(key, String(schema.default))).toBe(schema.default);
      } else {
        expect(parsePreference(key, 'null')).toBeUndefined();
      }
    }
  });
  test('quiet hours use the window default and allow overnight, not invalid clock strings', () => {
    for (const field of ['enabled', 'start', 'end']) {
      expect(getPreferenceSchema(`soundQuietHours.${field}`).default).toBe(DEFAULT_SOUND_QUIET_HOURS[field]);
    }
    for (const time of ['00:00', '23:59', '22:00', '08:00']) expect(parsePreference('soundQuietHours.start', time)).toBe(time);
    for (const time of ['24:00', '23:60', '8:00', '08:00\n', '08:00Z']) expect(parsePreference('soundQuietHours.end', time)).toBeUndefined();
  });
  test('booleans, enums, integer and opacity steps validate strictly', () => {
    expect(getPreferenceSchema('animationIdleSeconds').default).toBe(ANIMATION_IDLE.initial);
    expect(parsePreference('animationIdleSeconds', '300')).toBe(300);
    expect(parsePreference('animationIdleSeconds', '301')).toBeUndefined();
    expect(parsePreference('animationIdleSeconds', '1.0')).toBeUndefined();
    expect(parsePreference('backgroundOpacity', '0.15')).toBe(.15);
    for (const text of ['0.12', '0.1500001', '0.099999999999999999', '0.150000000000000001', '0.01', '1.01', '1e0', '0.5\n', 'NaN']) expect(parsePreference('backgroundOpacity', text)).toBeUndefined();
    expect(getPreferenceSchema('backgroundBlur').default).toBe(20);
    for (const [text, value] of [['0', 0], ['6', 6], ['12', 12], ['20', 20]]) {
      expect(parsePreference('backgroundBlur', text)).toBe(value);
      expect(parseVisualPreference('backgroundBlur', text)).toBe(value);
    }
    for (const text of ['-1', '1', '10', '15', '21', '6.0', '20\n', 'full']) expect(parsePreference('backgroundBlur', text)).toBeUndefined();
    expect(parsePreference('openByDefault.shell', 'false')).toBe(false);
    expect(parsePreference('openByDefault.shell', 'true')).toBe(true);
    for (const text of ['TRUE', '1', 'yes', '"true"']) expect(parsePreference('sound', text)).toBeUndefined();
    expect(parsePreference('reviewGraphFlow', 'top-to-bottom')).toBe('top-to-bottom');
    expect(parsePreference('reviewGraphFlow', 'vertical')).toBeUndefined();
    expect(parsePreference('conversationWidth', '720')).toBe(720);
    expect(parsePreference('conversationWidth', '721')).toBeUndefined();
    expect(parsePreference('reviewPanel.panelShare', '0.333333')).toBe(.333333);
    expect(parsePreference('reviewPanel.panelShare', '0.71')).toBeUndefined();
    expect(isSavedPreference('reviewPanel.panelShare', null)).toBe(true);
    expect(isPreference('reviewPanel.panelShare', null)).toBe(false);
    expect(getPreferenceSchema('routines.groups.once').default).toBeNull();
    expect(isSavedPreference('routines.groups.once', null)).toBe(false);
  });
  test('local mirrors are not canonical budgets or consent', () => {
    for (const key of ['agents', 'dailyTokens', 'usageEvents', 'feedback']) {
      expect(getPreferenceSchema(key).source).toBe('local-mirror');
      expect(getPreferenceSchema(key).canonical).toBeString();
    }
    expect(parsePreference('agents', '100')).toBe(100);
    expect(parsePreference('agents', '101')).toBeUndefined();
    expect(parsePreference('dailyTokens', '20000000')).toBe(20_000_000);
    expect(parsePreference('dailyTokens', '15000000')).toBeUndefined();
  });
  test('does not expose settings objects, free-form paths, private data, credentials or approvals', () => {
    for (const key of ['newHobkin', 'newHobkin.cwd', 'lastCompute', 'lastCompute.0.machine', 'screensOutOfMenu.github', 'reviewPanel', 'reviewPanel.any', 'routines.groups.any', 'browser', 'apiKey', 'approval', '__proto__', 'constructor', 'toString', 'openByDefault.__proto__', 'openByDefault[change]']) {
      expect(getPreferenceSchema(key)).toBeUndefined();
      expect(parsePreference(key, 'true')).toBeUndefined();
      expect(isPreference(key, true)).toBe(false);
    }
    expect(parseVisualPreference('sound', 'true')).toBeUndefined();
    expect(parseVisualPreference('movement', 'still')).toBe('still');
    expect(parsePreference('sound', '{"enabled":true}')).toBeUndefined();
  });
});
