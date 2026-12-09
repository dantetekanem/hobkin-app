export interface ReadinessResult {project:string;name:string;status:string;ready:boolean;work:string;activeRun:string|null;checkedAt:string|null;item:string|null;needs:string[];parts:object[];links:object;surveyHead:string|null;savedHead:string|null;reason:string|null}
export interface ReadinessInspection {result:ReadinessResult;identity:unknown;folder:{path:string;dev:number;ino:number}|null}
export function inspectReadiness(root:string,slug:string):ReadinessInspection|null;
export function readinessHead(folder:string):Promise<{branch:string;head:string}|null>;
export function admitReadiness(root:string,slug:string):{message:string;key?:string};
