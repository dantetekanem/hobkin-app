const choice = (...values) => value => values.includes(value);
const validators = Object.freeze({
  movement: choice('system', 'lively', 'still'),
  animationIdleSeconds: value => Number.isInteger(value) && value >= 1 && value <= 300,
  messageReveal: choice('natural', 'blocks'),
  typeFace: choice('space-grotesk', 'inter', 'geist', 'dm-sans', 'figtree'),
  fontSize: choice('default', 'small', 'large', 'extra-large'),
  backgroundOpacity: value => Number.isFinite(value) && value >= 0.1 && value <= 1,
});
export const isVisualPreference = (key, value) => typeof key === 'string' && Object.hasOwn(validators, key) && validators[key](value);
export const isPreferenceVersion = value => value === 'missing' || typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
export function parseVisualPreference(key, input) {
  // These options are scalars, never arbitrary JSON. Numeric keys require explicit decimal notation.
  const value = key === 'animationIdleSeconds' ? (/^[1-9]\d{0,2}$/.test(input) && input.trim() === input ? Number(input) : undefined)
    : key === 'backgroundOpacity' ? (/^(?:0\.[1-9]\d*|1(?:\.0+)?)$/.test(input) && input.length <= 20 && input.trim() === input ? Number(input) : undefined)
      : input;
  return isVisualPreference(key, value) ? value : undefined;
}
