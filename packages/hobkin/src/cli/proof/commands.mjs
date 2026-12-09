import { join } from 'node:path';
import { CHECK_USAGE, parseCheckArgs, runCheck, stopProof } from './check.mjs';
import { runFolder } from './record.mjs';
import { setupProof } from './setup.mjs';
import { LIST_USAGE, SHOW_USAGE, runInspectCommand } from './inspect-command.mjs';

import { AGAIN_USAGE, runAgainCommand } from './again-command.mjs';
import { GRAPH_USAGE, runGraphCommand } from './graph-command.mjs';
import { MATH_USAGE, runMathCommand } from './math-command.mjs';
import { PROOF_OPEN_USAGE } from './window-contract.mjs';

const USAGE = `${CHECK_USAGE}\n       hobkin proof stop <id>\n       hobkin proof setup\n       ${LIST_USAGE}\n       ${SHOW_USAGE}\n       ${AGAIN_USAGE}\n       ${GRAPH_USAGE}\n       ${MATH_USAGE}\n       ${PROOF_OPEN_USAGE}`;

/** A check exits 0 only when it holds; list and show inspect saved results without checking a model. */
export async function runProofCommand(home, args, output, { signals = process } = {}) {
  const [command, ...rest] = args;
  if (args.length === 0 || (rest.length === 0 && ['help', '--help', '-h'].includes(command))) {
    output.write(`${USAGE}\n\nlist and show inspect local proof records without starting or stopping a check.\n`);
    return 0;
  }
  if (command === 'list' || command === 'show') return runInspectCommand(home, command, rest, output);
  if (command === 'again') return runAgainCommand(home, rest, output, { signals });
  if (command === 'trace' || command === 'states') return runGraphCommand(home, command, rest, output);
  if (command === 'math') return runMathCommand(home, rest, output);
  if (command === 'check') {
    const options = parseCheckArgs(rest);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signals.on('SIGTERM', abort);
    signals.on('SIGINT', abort);
    try {
      const run = await runCheck({ ...options, home, signal: controller.signal });
      const { id, outcome, spec, broken, message, stats, counts } = run;
      output.write(`${JSON.stringify({ id, outcome, spec, ...(broken ? { broken } : {}), ...(message ? { message } : {}), stats, counts, result: join(runFolder(home, id), 'result.json') })}\n`);
      return outcome === 'holds' ? 0 : 1;
    } finally {
      signals.removeListener('SIGTERM', abort);
      signals.removeListener('SIGINT', abort);
    }
  }
  if (command === 'stop' && rest.length === 1) {
    const stopped = await stopProof({ home, id: rest[0] });
    output.write(`${JSON.stringify(stopped)}\n`);
    return stopped.status === 'refused' ? 1 : 0;
  }
  if (command === 'setup' && !rest.length) {
    const said = await setupProof({ home });
    output.write(`${said.message}\n`);
    return said.ok ? 0 : 1;
  }
  throw Error(USAGE);
}
