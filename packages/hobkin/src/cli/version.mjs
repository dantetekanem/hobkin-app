import { readFileSync } from 'node:fs';

/** The version Hobkin runs, from its package.json, which the changelog's numbered sections follow. */
export const HOBKIN_VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
