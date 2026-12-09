export type SetupControlsAction = {kind:'setup-controls-window';op:'status'}|{kind:'setup-controls-window';op:'open';step?:string}|{kind:'setup-controls-window';op:'next'|'back';step:string;line:number}|{kind:'setup-controls-window';op:'skip'|'finish';step:string}|{kind:'setup-controls-window';op:'answer';step:string;question?:string;value:string};
export interface SetupControlsReceipt {op:SetupControlsAction['op'];step:string|null;line:number|null;question?:string;effect:'closed'|'opening'|'inspected'|'navigated'|'saved'|'answered'|'awaiting-human'}
export interface SetupControlsView {screen:'setup';revision:number;visible:true;focus:null;overlay:'setup'|null;selection:null;overlayStack:['setup']|[];setupControls:SetupControlsReceipt}
export const SETUP_CONTROLS_HELP:string;
export function isSetupControlsAction(a:unknown):a is SetupControlsAction;
export function isSetupControlsView(v:unknown):v is SetupControlsView;
export function matchesSetupControlsView(a:unknown,v:unknown):v is SetupControlsView;
export function parseSetupControlsArgs(args:string[],open?:boolean):{action:SetupControlsAction;json:boolean}|undefined;
