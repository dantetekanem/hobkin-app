type HumanStep = 'first-run'|'usage'|'tour';
type CardOp = 'focus'|'keep'|'drop'|'cancel';
type GroupOp = 'inspect'|'more'|'next'|'previous'|'done';
export type SetupSuggestionsAction = {kind:'setup-suggestions-window';step:HumanStep;op:'inspect'} | {kind:'setup-suggestions-window';step:'routines';op:GroupOp} | {kind:'setup-suggestions-window';step:'routines';op:CardOp;card:string} | {kind:'setup-suggestions-window';step:'routines';op:'edit';card:string;cadence?:string;exclusions?:string;answer?:string};
export interface SetupSuggestionCard {key:string;title:string;mark:'kept'|'dropped'|null;cadence:string;exclusions:string}
export type SetupSuggestionsReceipt = {step:HumanStep;op:'inspect';status:'awaiting-human'} | {step:'routines';op:CardOp|GroupOp|'edit';status:'inspected'|'focused'|'draft'|'refused'|'awaiting-human';goal:string;cards:SetupSuggestionCard[];card?:string;answerEdited?:true};
export type SetupSuggestionsView={screen:'setup';revision:number;visible:true;focus:null;overlay:'setup';selection:null;overlayStack:['setup'];setupSuggestions:SetupSuggestionsReceipt};
export const SETUP_SUGGESTIONS_HELP:string;
export function parseSetupSuggestionsArgs(args:readonly string[]):{action:SetupSuggestionsAction;json:boolean}|undefined;
export function isSetupSuggestionsAction(v:unknown):v is SetupSuggestionsAction;
export function isSetupSuggestionsView(v:unknown):v is SetupSuggestionsView;
export function matchesSetupSuggestionsView(a:unknown,v:unknown):v is SetupSuggestionsView;
