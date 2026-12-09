import { createReadStream } from 'node:fs';
import { isAbsolute } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { runUiDrive, parseUiDrive } from './ui-drive.mjs';
import { isExperimentStartAction } from './experiment-start-contract.mjs';
export const EXPERIMENT_START_HELP = '  autoresearch start ID --from-run RUN --project SLUG --goal-file FILE|- [--worktree ABS] [--json]\n    Prepare the exact Start experiment control in the native window. Only a person can click Start.\n';
export async function parseExperimentStart(args, input = process.stdin, { isAbsolutePath = isAbsolute } = {}) {
  if (args.length === 1 && ['--help','-h','help'].includes(args[0])) return { help: true };
  const words = [...args], id = words.shift()?.replace(/^durable:/,'');
  const action = { kind:'chat-window', op:'experiment-handoff', target:`durable:${id}` };
  let file, json = false;
  const flags = new Set();
  while(words.length) {
    const flag = words.shift();
    if (flags.has(flag)) throw Error(EXPERIMENT_START_HELP);
    flags.add(flag);
    if (flag === '--json') { json = true; continue; }
    const value = words.shift();
    if (!value || value.startsWith('--')) throw Error(EXPERIMENT_START_HELP);
    if (flag === '--from-run') action.fromRun = value;
    else if (flag === '--project') action.project = value;
    else if (flag === '--worktree') action.worktree = value;
    else if (flag === '--goal-file') file = value;
    else throw Error(EXPERIMENT_START_HELP);
  }
  if (!file || !isExperimentStartAction({...action,task:'pending'}, isAbsolutePath)) throw Error(EXPERIMENT_START_HELP);
  let size=0;const chunks=[];
  if (file !== '-' && !(await stat(file)).isFile()) throw Error('Choose a goal text file.');
  for await (const chunk of file==='-' ? input : createReadStream(file)) { const b=Buffer.from(chunk);size+=b.length;if(size>32768)throw Error('Goal is too large.');chunks.push(b); }
  action.task = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
  if (!isExperimentStartAction(action, isAbsolutePath) || Buffer.byteLength(JSON.stringify({v:1,action}))>4096) throw Error('Provide bounded ordinary goal text that fits the native window request (4096 bytes).');
  return {action,json};
}
export async function runExperimentStart(root,args) {
  const parsed = await parseExperimentStart(args);
  if(parsed.help)return EXPERIMENT_START_HELP;
  if(parsed.action.worktree) {
    try { parsed.action.worktree = await realpath(parsed.action.worktree); } catch { throw Error('The requested worktree is unavailable. Nothing was prepared.'); }
    if(!isExperimentStartAction(parsed.action, isAbsolute) || Buffer.byteLength(JSON.stringify({v:1,action:parsed.action}))>4096) throw Error('The real worktree path does not fit the native window request.');
  }
  await runUiDrive(root,parseUiDrive('open',['agent',parsed.action.target,'--json']));
  return await runUiDrive(root,parsed);
}
