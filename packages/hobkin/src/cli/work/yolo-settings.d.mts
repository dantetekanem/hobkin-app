export type YoloValue = boolean | number | string | null | string[]
export type YoloSettingsRequest = {action:'show';project:string|null} | ({project:string|null;confirm?:string} & ({action:'switch';on:boolean}|{action:'propose';key:string;value:YoloValue}|{action:'inherit';key:string}))
export type YoloTarget = {slug:string; name:string; path:string|null; remote:string|null; kind:'goal'|'code'}
export type YoloScope = {project:YoloTarget|null;eligible?:boolean;on?:boolean;effectiveOn?:boolean;rules?:Record<string,YoloValue>;overrides?:string[]}
export type YoloShown = {current:YoloScope;peers:YoloScope[];globalOn:boolean;workEnabled:boolean;rate:number;rateRange:{lowest:number;highest:number};globalOnly:string[];legacySwitches:boolean}
export type YoloDiff = {project:YoloTarget|null;before:Record<string,unknown>;after:Record<string,unknown>}
export function isYoloSettingsRequest(request:unknown): request is YoloSettingsRequest
export function inspectYoloSettings(root:string,request:YoloSettingsRequest): {status:'invalid'|'stale'|'unsupported';legacy?:unknown;reason?:string}|{status:'read';shown:YoloShown}|{status:'preview';shown:YoloShown;field:string;diff:YoloDiff[];effect:string;identity:unknown}
export function applyYoloSettings(root:string,request:Exclude<YoloSettingsRequest,{action:'show'}>,guard:()=>void):unknown
