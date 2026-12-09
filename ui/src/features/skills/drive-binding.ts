import type { SkillEntry, SkillFile, SkillsState } from '#shared/pi-resources/wire.ts'

export interface SkillSelection {path:string;ask:boolean;confirm?:'enable'|'disable';version?:string}
export interface SkillsMount {
  root: HTMLElement
  home: string
  epoch: number
  live: SkillsState|null
  query: string
  selection: SkillSelection|null
  filter(query:string):void
  select(next:SkillSelection|null):void
  refresh():Promise<void>
}
export interface SkillDetailMount {root:HTMLElement;path:string;file:SkillFile|null;ask:boolean;confirm?:'enable'|'disable';dirty?:()=>boolean;ready:()=>boolean}
let screen:SkillsMount|undefined, detail:SkillDetailMount|undefined
export const mountedSkills=()=>screen
export function commitSkills(value:SkillsMount){screen=value;return()=>{if(screen===value)screen=undefined}}
export const mountedSkillDetail=()=>detail
export function commitSkillDetail(value:SkillDetailMount){detail=value;return()=>{if(detail===value)detail=undefined}}
export const canToggle=(skill:SkillEntry)=>!skill.problem&&!skill.shadowedBy
