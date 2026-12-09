export type ProofPart = 'run' | 'graph' | 'math';
export interface LegacyOpenProofAction { kind:'open-proof'; id:string; part:ProofPart; step:number|null; failure:boolean; definition:string|null }
export interface GraphDisplayOptions {view:'path'|'around'|'grouped'|null; lens:string|null; search:string|null; state:string|null}
export interface MathDisplayOptions {mode:'math'|'words'|'both'|null; steps:'all'|'fewer'|null}
export type DisplayProofAction = {kind:'open-proof';id:string;part:'graph';options:GraphDisplayOptions} | {kind:'open-proof';id:string;part:'math';options:MathDisplayOptions};
export interface AdjacentProofAction {kind:'open-proof';id:string;adjacent:'previous'|'next'}
export type OpenProofAction = LegacyOpenProofAction | DisplayProofAction | AdjacentProofAction;
export type ProofWindowReceipt = Omit<LegacyOpenProofAction,'kind'> | {id:string;part:'graph';options:GraphDisplayOptions} | {id:string;part:'math';options:MathDisplayOptions} | {id:string;source:string;adjacent:'previous'|'next'};
export const PROOF_OPEN_USAGE: string;
export function isProofId(value:unknown): value is string;
export function isProofPart(value:unknown): value is ProofPart;
export function isProofStep(value:unknown): value is number;
export function isProofDefinition(value:unknown): value is string;
export function isOpenProofAction(action:unknown):action is OpenProofAction;
export function matchesProofWindow(action:unknown,view:unknown):boolean;
export function isProofWindowView(view:unknown):boolean;
export function parseProofOpen(args:string[]):{action:OpenProofAction;json:boolean};
