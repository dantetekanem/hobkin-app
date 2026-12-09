export interface AutoresearchLaunch { kind:'autoresearch-launch'; project:string|null; tier:'fast'|'mid'|'high'|'max'; goal:string|null }
export interface AutoresearchLaunchReceipt { project: string|null; tier: AutoresearchLaunch['tier']; cwd:string }
export function isAutoresearchLaunch(v:unknown): v is AutoresearchLaunch;
export function isAutoresearchLaunchView(v:unknown): boolean;
export function matchesAutoresearchLaunch(a:unknown,v:unknown): boolean;
export function goal(v:unknown):v is string;
