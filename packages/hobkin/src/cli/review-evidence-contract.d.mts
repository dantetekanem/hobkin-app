export type EvidencePart='steps'|'description'|'overview'|'risks'|'evidence'|'checks'|'metrics'|'author'|'tests'|'source'|'shortcuts';
interface Identity {kind:'review-detail';id:string;repo:string;head:string;layer:string}
export type EvidenceAction=Identity & ({op:'evidence-read';part:EvidencePart}|{op:'evidence-open'|'evidence-close';part:'steps'|'description'}|{op:'proof-open';run:string;part:'run'|'graph'|'math';failure:number|null}|{op:'proof-next'|'proof-previous'|'proof-next-failure'|'proof-previous-failure'|'proof-full'|'proof-repeat'|'proof-close'|'proof-read';run:string}|{op:'proof-search';run:string;query:string});
export type EvidenceState={part:EvidencePart;data:unknown}|{part:'steps'|'description';open:boolean}|{run:string;part:'run'|'graph'|'math';failure:number|null;status:'recorded'|'checking'|'closed'|'requested';query?:string}|{run:string;part:'run'|'graph'|'math';failure:number|null;status:'human-handoff';command:string};
export interface EvidenceReceipt {action:EvidenceAction;state:EvidenceState}
export function isEvidenceAction(a:unknown):a is EvidenceAction;
export function parseEvidenceArgs(command:string,args:string[]):{action:EvidenceAction;json:boolean}|undefined;
export function matchesEvidence(action:unknown,view:unknown):boolean;
export function isEvidenceView(view:unknown):boolean;
export const EVIDENCE_USAGE:string;
