export type ActionAnswer={value:string}|{typed:string};
export type DecisionOperatorRequest={op:'list'}|{op:'show';id:string}|{op:'dismiss';id:string;ref:string}|{op:'answer';id:string;ref:string;answer:ActionAnswer|{number:number}};
export function operatorRef(value:unknown):value is string;
export function isDecisionOperatorRequest(value:unknown):value is DecisionOperatorRequest;
export function parseDecisionOperator(args:string[]):{help:true}|{request:DecisionOperatorRequest;json:boolean};
export const DECISION_OPERATOR_HELP:string;
