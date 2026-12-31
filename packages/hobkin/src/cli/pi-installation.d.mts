export const PI_VERSION: string;
export const PI_MISSING: string;
export function piSdkEntry(): string | null;
export function piCliPath(): string | null;
export function piSdkVersion(): string | null;
export function piSdkUrl(): string;
export function loadPiSdk(): Promise<Record<string, unknown>>;
