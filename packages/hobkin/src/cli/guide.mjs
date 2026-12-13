import { readFileSync } from 'node:fs';

/*
 * `hobkin guide <topic>`: the whole guide for something agents do only now and then. The directions every agent reads
 * on every turn keep the few rules that always hold and send it here when the work needs the rest, so each turn
 * re-sends less. A guide is the same for every home, so it needs none.
 */

/** Each topic, with the line the list gives it. Its guide is `<topic>-guide.md` beside the other prompts. */
export const GUIDES = Object.freeze({
  canvas: 'drawing on the canvas: the commands, the kit and the rules',
  widgets: "building Home's widgets: the commands, the format and the recipes",
  pet: 'designing a custom pet: the hobkin-pet block',
  'files-changed': 'the hobkin-files block that ends a finished task, and how to count it',
  'work-mode': 'work mode: the queue, the <hobkin-work> block, the commands and the limits',
  deploy: 'landing and deploying finished work, Deploy now? and YOLO mode',
  taste: "keeping and using the user's taste profile",
  ask: 'asking the user: the fields of a question and of something for them to do',
  model: 'modelling a state machine in TLA+ and checking the model',
  proofs: 'proof work: models and tests that land by themselves',
  stack: 'building a big change as a stack of small branches',
  flags: 'when a change gets a flag',
});

export const GUIDE_USAGE = `Usage: hobkin guide [list | ${Object.keys(GUIDES).join(' | ')}]`;

const guideText = topic => readFileSync(new URL(`../prompts/${topic}-guide.md`, import.meta.url), 'utf8');

function listing() {
  const width = Math.max(...Object.keys(GUIDES).map(topic => topic.length));
  const rows = Object.entries(GUIDES).map(([topic, line]) => `  ${topic.padEnd(width)}  ${line}`);
  return `hobkin guide <topic> prints the whole guide for one topic. Read one only when the work needs it.\n${rows.join('\n')}\n`;
}

/** What `hobkin guide` prints: one topic's guide, or the topics for `list`, `help` or nothing at all. */
export function runGuideCommand(args) {
  const [topic = 'list', ...extra] = args;
  if (extra.length) throw Error(GUIDE_USAGE);
  if (topic === 'list' || topic === 'help') return listing();
  if (!Object.hasOwn(GUIDES, topic)) throw Error(GUIDE_USAGE);
  return guideText(topic);
}
