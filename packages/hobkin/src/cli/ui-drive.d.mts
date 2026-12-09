import type { UiDriveAction } from '../../../../shared/protocol/ui-drive.ts';
export const UI_DRIVE_HELP: string;
export function parseUiDrive(command: string, args: string[]): { action: UiDriveAction; json: boolean } | { help: true };
export function runUiDrive(root: string, options: { action: UiDriveAction; json: boolean }, fetchImpl?: typeof fetch): Promise<string>;
