export type ThemeBase = 'light'|'dark'|'system'|'northern-lights';
export type ThemesAction = {kind:'themes-list'} | {kind:'themes-request';text:string} | {kind:'themes-preview';id:string;version:string} | {kind:'themes-use';id:string;version:string} | {kind:'themes-remove';id:string;version:string} | {kind:'themes-rename';id:string;name:string;version:string} | {kind:'themes-base';base:ThemeBase;version:string} | {kind:'themes-restore';id:string;version:string};
export type ThemesList = {current:ThemeBase|'custom';version:string;restore:string|null;limit:12;choices:{id:string;title:string;version:string;on:boolean;visible:boolean}[]};
export type ThemesReceipt = (ThemesAction & {status:'pending'|'stale'|'unavailable'}) | (Extract<ThemesAction,{kind:'themes-preview'|'themes-request'}> & {status:'pending';result:{handoff:true}}) | (Extract<ThemesAction,{kind:'themes-list'}> & {status:'applied';result:ThemesList}) | (Extract<ThemesAction,{kind:'themes-base'}> & {status:'applied';result:{current:ThemeBase}}) | (Extract<ThemesAction,{kind:'themes-use'|'themes-restore'}> & {status:'applied';result:{current:'custom';id:string}}) | (Extract<ThemesAction,{kind:'themes-rename'}> & {status:'applied';result:{id:string;name:string}}) | (Extract<ThemesAction,{kind:'themes-remove'}> & {status:'applied';result:{id:string;removed:true}});
export const THEMES_SETTINGS_HELP:string;
export function isThemesAction(a:unknown):a is ThemesAction;
export function parseThemesArgs(args:readonly string[]):ThemesAction;
export function isThemesReceipt(r:unknown):r is ThemesReceipt;
export function matchesThemesReceipt(a:unknown,r:unknown):boolean;
