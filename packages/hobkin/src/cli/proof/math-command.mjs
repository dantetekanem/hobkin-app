import { parseUiDrive, runUiDrive } from '../ui-drive.mjs';

export const MATH_USAGE = 'hobkin proof math RUN [--definition D|--step N|[--mode math|words|both] [--steps all|fewer]] [--json]';

/** The proof-math shorthand opens the same native selection as open proof --part math. */
export function parseMathArgs(args) {
  const [run, ...options] = args;
  if (!run || run.startsWith('-')) throw Error(MATH_USAGE);
  const flags = [...options];
  while(flags.length){const flag=flags.shift(); if(flag==='--json')continue; if(!['--definition','--step','--mode','--steps'].includes(flag)||!flags.length)throw Error(MATH_USAGE); flags.shift();}
  return parseUiDrive('open', ['proof', run, '--part', 'math', ...options]);
}

export async function runMathCommand(home, args, output) {
  if (args.length === 1 && ['help', '--help', '-h'].includes(args[0])) {
    output.write(`${MATH_USAGE}\n`);
    return 0;
  }
  output.write(await runUiDrive(home, parseMathArgs(args)));
  return 0;
}
