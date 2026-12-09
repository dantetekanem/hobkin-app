export interface HomeEntry { id: string; title: string; actions: {label:string;destination:string;ref?:string;availability?:'offered'|'not-visible'|'human-only'|'unsupported'}[] }
export interface HomeProjection {
  source: 'mounted-home'
  selectedCard: string | null
  asOf: number
  status: 'available' | 'unavailable'
  sections: {id:string;kind:string;title:string;summary:string|null; status:'available'|'empty'|'unavailable'; reading?:{asOf:number;lines:string[]};entries:HomeEntry[]}[]
}

export interface HomeChoice {ref:string;destination:string;id:string}

export type HomeGuideAction = {kind:'home-guide';surface:'tour';op:'show'|'open'|'next'|'back'|'skip'|'done'} | {kind:'home-guide';surface:'tip';op:'show'|'close'}
export interface HomeGuide {surface:'tour'|'tip';status:'available'|'unavailable'|'closed';id:string|null;title:string|null;at:number|null;stops:number|null;actions:string[]}
