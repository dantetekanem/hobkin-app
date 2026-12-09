type Identity={kind:'review-detail';id:string;repo:string;head:string;layer:string}
export type SuggestionAction=Identity&({op:'suggestion-list'}|{op:'suggestion-focus';ref:string})
export type SuggestionReceipt={action:Identity&{op:'suggestion-list'};state:{status:'observed';suggestions:{ref:string;note:string}[]}}|{action:Identity&{op:'suggestion-focus';ref:string};state:{status:'human-handoff';control:'Use it';ref:string}}
export const SUGGESTION_HELP:string
export function isSuggestionAction(a:unknown):a is SuggestionAction
export function parseSuggestionArgs(command:string,args:string[]):{action:SuggestionAction;json:boolean}|undefined
export function matchesSuggestion(a:SuggestionAction,v:unknown):boolean
