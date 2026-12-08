export const MAX_UI_SETTINGS_BYTES: number;
export function uiSettingsVersion(bytes: Buffer | string): string;
export function readUiSettingsFile(root: string): { version: string; values: Record<string, unknown> | null };
