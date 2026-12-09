export function parseArguments(args:readonly string[]):{command:string;root:string;explicitRoot:boolean;plain:boolean;args:string[]};
export function main(args?:readonly string[],output?:{write(text:string):unknown},dependencies?:Record<string,unknown>):Promise<number>;
export function failureLine(error:{message:string;code?:string;path?:unknown}):string;
