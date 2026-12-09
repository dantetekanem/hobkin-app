export type LaunchHintKey = 'newHobkin' | 'lastCompute';
export type MountedLaunchHint = {
  form: 'chat' | 'ludicrous';
  engine: 'tier' | 'pi' | 'claude' | 'antigravity' | 'autoresearch' | 'ludicrous' | 'unknown';
  tier: 'fast' | 'mid' | 'high' | 'max' | 30 | 50 | 100 | 'unknown';
  folder: 'home' | 'project' | 'unknown';
  machine: 'local' | 'named' | 'unknown';
  subagents: 'local' | 'named' | 'unknown';
  workspace: 'present' | 'absent' | 'unknown';
  source: 'project' | 'empty' | 'none' | 'unknown';
  admission: 'not observed';
};
export function isLaunchHintKey(key: unknown): key is LaunchHintKey;
export function isMountedLaunchHint(key: unknown, value: unknown): value is MountedLaunchHint;
export function projectLaunchDefault(key: unknown, values: unknown): Record<string, unknown> | undefined;
