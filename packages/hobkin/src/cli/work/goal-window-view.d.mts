import type { GoalWindowReceipt } from './goal-window-contract.mjs';
export interface GoalWindowView {screen:'project'|'agent';revision:number;visible:true;focus:null;overlay:null;selection:null;overlayStack:[];goalWindow:GoalWindowReceipt}
export function isGoalWindowView(v:unknown):v is GoalWindowView;
export function goalWindowView(action:unknown,view:unknown,token:string):GoalWindowView;
