export type ReviewOrder='easiest'|'priority'|'newest'|'oldest'|'smallest'
export type ReviewJourneyAction={kind:'review-journey';op:'list';project?:string;order?:ReviewOrder}|{kind:'review-journey';op:'show';id:string}|{kind:'review-journey';op:'open'|'story-start'|'story-next';id:string;repo:string;head:string;layer?:string}|{kind:'review-journey';op:'layer-next'|'layer-prev'|'layer-select';id:string;repo:string;head:string;layer:string;fromId:string;fromHead:string;fromLayer:string}
export interface ReviewJourneyRow {id:string;repo:string;head:string|null;title:string;state:'idle'|'preparing'|'ready'|'failed';standing:'requested'|'ready'|'reviewing'|'waits'|'merging'|'failed';kind:'change'|'pull';project:string;layer:string;position:number|null;stack:string|null;pr?:string}
export interface ReviewJourneyReceipt{op:ReviewJourneyAction['op'];source:'mounted-reader'|'host-queue';order:ReviewOrder;project?:string;rows:ReviewJourneyRow[];from?:ReviewJourneyRow}
export function isReviewJourneyAction(v:unknown):v is ReviewJourneyAction
export function matchesReviewQueue(action:ReviewJourneyAction,receipt:unknown):boolean
export function isReviewJourneyView(v:unknown):boolean
export function matchesReviewJourney(a:ReviewJourneyAction,v:unknown):boolean
export function parseReviewJourneyArgs(command:string,args:string[]):{action:ReviewJourneyAction;json:boolean}|{help:true}|undefined
