import type { ProjectWindowReceipt } from './project-window-contract.mjs';
export interface ProjectWindowView { screen:'project'|'world'|'agent'; revision:number; visible:true; focus:null; overlay:null; selection:null;overlayStack:[];projectWindow:ProjectWindowReceipt }
export function isProjectWindowView(v:unknown):v is ProjectWindowView;
export function projectWindowScreen(v:ProjectWindowReceipt):ProjectWindowView['screen'];
export function projectWindowView(action:unknown,view:unknown,token:string):ProjectWindowView;
