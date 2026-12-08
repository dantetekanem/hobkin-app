export type PreferenceValue = string | number | boolean;
export type PreferenceSource = 'window-preference' | 'local-mirror' | 'launch-default';
export interface PreferenceSchemaEntry {
  readonly path: readonly string[];
  readonly type: 'boolean' | 'enum' | 'integer' | 'number' | 'time';
  /** Null denotes automatic window behavior, not a value that can be passed to the setter. */
  readonly default: PreferenceValue | null;
  readonly source: PreferenceSource;
  readonly writable: boolean;
  readonly note?: string;
  readonly canonical?: string;
  readonly values?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}
export const PREFERENCE_SCHEMA_VERSION: 1;
export const PREFERENCE_SCHEMA: Readonly<Record<string, PreferenceSchemaEntry>>;
export const PREFERENCE_UNSUPPORTED: Readonly<Record<string, string>>;
export function getPreferenceSchema(key: unknown): PreferenceSchemaEntry | undefined;
export function isWritablePreference(key: unknown): boolean;
export function isPreference(key: unknown, value: unknown): value is PreferenceValue;
export function isSavedPreference(key: unknown, value: unknown): value is PreferenceValue | null;
export function parsePreference(key: string, input: string): PreferenceValue | undefined;
export function isVisualPreference(key: unknown, value: unknown): boolean;
export function isPreferenceVersion(value: unknown): value is string;
export function parseVisualPreference(key: string, input: string): string | number | undefined;
