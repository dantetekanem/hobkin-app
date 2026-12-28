import { readFileSync } from 'node:fs';
import { wholeBrief } from './presidential-brief.mjs';

/*
 * `hobkin guide <topic>`: the whole guide for something agents do only now and then. The directions every agent reads
 * on every turn keep the few rules that always hold and send it here when the work needs the rest, so each turn
 * re-sends less. A guide is the same for every home, so it needs none.
 */

/** Each topic, with the line the list gives it. Its guide is `<topic>-guide.md` beside the other prompts, or what `ELSEWHERE` reads. */
export const GUIDES = Object.freeze({
  features: 'teaching a page, the first chat, navigation and experimental features',
  brief: 'writing for a busy person: the whole Presidential Brief, with its odds and examples',
  memory: "keeping Hobkin's memories of the user: how, what is worth it and how to word it",
  tell: 'messages between the main Hobkin and the durable ones',
  'hand-off': 'handing work to an agent: tiers, models, the flags of hobkin session and what a brief holds',
  durables: 'the durable Hobkins, from the main chat: reading and messaging them',
  wakes: 'a <hobkin-wake> turn: sessions that ended, schedules and messages',
  holds: 'a <hobkin-hold> turn: a check that is held, and what a check did',
  back: 'a <hobkin-brief> message: what is waiting, and the day',
  outside: "what the user's other sessions hand over in a <hobkin-work> block",
  learning: 'a <hobkin-learning> block, and which reports get read',
  settings: "Hobkin's own settings: models, the profile, AGENTS.md, telemetry and a tool that fails",
  questions: 'Action Items and the rules for a question',
  search: 'finding earlier work with qmd',
  show: "a picture, a page or a web page's card in a message",
  experiment: 'starting an experiment: the hobkin-experiment block',
  conference: 'proposing a conference between subagents',
  routines: "a routine's file, its timing and when it ends, running one now, and setup",
  canvas: 'drawing on the canvas: the commands, the kit and the rules',
  widgets: "building Home's widgets: the commands, the format and the recipes",
  pet: 'designing a custom pet: the hobkin-pet block',
  'files-changed': 'the hobkin-files block that ends a finished task, and how to count it',
  'work-mode': 'work mode: the queue, the <hobkin-work> block, the commands and the limits',
  deploy: 'landing and deploying finished work, Deploy now? and YOLO mode',
  taste: "keeping and using the user's taste profile",
  ask: 'asking the user: the fields of a question and of something for them to do',
  alerts: "a routine's hobkin-alert block, and a focus check",
  branches: 'registering a branch you made, and the steps still to do',
  model: 'modelling a state machine in TLA+ and checking the model',
  proofs: 'proof work: models and tests that land by themselves',
  stack: 'building a big change as a stack of small branches',
  flags: 'when a change gets a flag',
});

export const GUIDE_USAGE = `Usage: hobkin guide [list | ${Object.keys(GUIDES).join(' | ')}]`;

const promptText = name => readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), 'utf8');
/** Guides that something else already keeps: the shipped skill, and the page every home gets beside its routines, with what the main chat does to them. */
const ELSEWHERE = { brief: () => `${wholeBrief()}\n`, routines: () => `${promptText('routine-setup')}\n${promptText('routine-settings')}` };
const guideText = topic => (Object.hasOwn(ELSEWHERE, topic) ? ELSEWHERE[topic]() : promptText(`${topic}-guide`));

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
