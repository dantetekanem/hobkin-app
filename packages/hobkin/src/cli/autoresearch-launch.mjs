import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAutoresearchLaunch } from './autoresearch-launch-contract.mjs';
export const AUTORESEARCH_HELP = `  autoresearch new --discuss --tier fast|mid|high|max [--goal-file FILE|-] [--json]\n  autoresearch new --project P --tier T --goal-file FILE|- [--json]\n  open autoresearch ID [--json]\n  autoresearch start ID --from-run R --project P --goal-file FILE|- [--json]\n  autoresearch status|runs ID [--all] [--json] | autoresearch resume ID\n  New prepares the genuine native Start form. Only the user can start it. Home is discussion only.\n`;
const usage = () => { throw Error('Invalid autoresearch command. Run hobkin autoresearch --help.'); };
export async function parseAutoresearchLaunch(args, input = process.stdin) {
  const options = {};
  for (let i=0;i<args.length;i++) {
    const key = args[i];
    if (!['--discuss','--project','--tier','--goal-file','--json'].includes(key) || Object.hasOwn(options,key)) usage();
    if (key === '--json' || key === '--discuss') options[key] = true;
    else {
      const v = args[++i];
      if (!v || v.startsWith('--')) usage();
      options[key] = v;
    }
  }
  if (!!options['--discuss'] === !!options['--project'] || !['fast','mid','high','max'].includes(options['--tier']) || options['--project'] && !options['--goal-file']) usage();
  let goal = null;
  if (options['--goal-file']) {
    let handle;
    try {
      const chunks = []; let size = 0;
      const collect = chunk => { const b=Buffer.from(chunk); size+=b.length; if(size>32768) usage(); chunks.push(b); };
      if(options['--goal-file']==='-') for await(const chunk of input) collect(chunk);
      else {
        handle=await open(options['--goal-file'],constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        if(!(await handle.stat()).isFile()) usage();
        const bytes=Buffer.alloc(32769); let n=0;
        while(n<bytes.length) { const step=await handle.read(bytes,n,bytes.length-n,n); if(!step.bytesRead)break; n+=step.bytesRead; }
        collect(bytes.subarray(0,n));
      }
      goal=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)).replace(/\r\n/g,'\n').trim();
    } catch { throw Error('Could not read bounded Autoresearch goal.'); }
    finally { await handle?.close(); }
  }
  const action={kind:'autoresearch-launch',project:options['--project']??null,tier:options['--tier'],goal};
  if(!isAutoresearchLaunch(action))usage();
  if(Buffer.byteLength(JSON.stringify({v:1,action}))>4096) throw Error('Provide bounded ordinary goal text that fits the native window request (4096 bytes).');
  return {action,json:!!options['--json']};
}
