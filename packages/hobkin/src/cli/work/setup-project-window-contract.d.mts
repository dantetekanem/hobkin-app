export type SetupProjectAction = {kind:'setup-project-window';question:'projects-folder'|'projects';op:'focus'|'cancel'} | {kind:'setup-project-window';question:'projects-folder';op:'stage'|'suggest';path:string} | {kind:'setup-project-window';question:'projects';op:'pick';path:string;on:boolean};
export type SetupProjectView = {screen:'setup';revision:number;visible:true;focus:null;overlay:'setup';selection:null;overlayStack:['setup'];setupProject:SetupProjectAction};
export function isSetupProjectAction(v:unknown):v is SetupProjectAction;
export function isSetupProjectView(v:unknown):v is SetupProjectView;
export function matchesSetupProjectView(action:unknown,v:unknown):v is SetupProjectView;
export function parseSetupProjectArgs(args:readonly string[]):{action:SetupProjectAction;json:boolean};
