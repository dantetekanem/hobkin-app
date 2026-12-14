import type { SkillEntry, SkillFile } from '../../../../shared/pi-resources/wire.ts';
export type SkillsDriveAction = {kind:'skills-drive'} & ({op:'open'|'close'}|{op:'list'|'refresh'}|{op:'search';query:string}|{op:'show';path:string}|{op:'open-detail'|'ask';path:string}|{op:'enable'|'disable';path:string;version:string});
export type SkillsDriveReceipt = {op:SkillsDriveAction['op'];query:string|null;selected:string|null;entries:(SkillEntry&{version:string})[];more:boolean;file:SkillFile|null;status:'observed'|'awaiting-user'|'unsent';reloadRequired:boolean;persisted:false;settings:string;readAt:string;problems:string[]};
export const SKILLS_DRIVE_HELP:string;
export function parseSkillsDrive(command:string,args:string[]):{help:true}|{action:SkillsDriveAction;json:boolean}|undefined;
export function isSkillsDriveAction(value:unknown):value is SkillsDriveAction;
export function isSkillsDriveView(value:unknown):boolean;
export function matchesSkillsReceipt(action:unknown,receipt:unknown):boolean;
export function matchesSkillsDrive(action:unknown,view:unknown):boolean;
