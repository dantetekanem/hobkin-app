import type { HomeProjection, HomeChoice, HomeGuide } from '../../../../shared/protocol/ui-drive-home.ts';
export function isHomeWindowView(value: unknown): value is {screen:'home';revision:number;visible:true;focus:string|null;overlay:null;selection:null;home:HomeProjection};
export function isHomeChoiceView(value: unknown): value is {screen:string;revision:number;visible:true;focus:string|null;overlay:null;selection:null;homeChoice:HomeChoice};
export function isHomeGuideView(value:unknown): value is {screen:string;revision:number;visible:true;focus:string|null;overlay:string|null;selection:null;homeGuide:HomeGuide};
