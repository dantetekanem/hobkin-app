#!/usr/bin/env bun
import './bun-runtime.mjs';
import { presentationNouns, PRESENTATION_SETTINGS_HELP } from './presentation-settings-contract.mjs';
import { resolve } from 'node:path';
import { defaultRoot, initialize, legacySources, loadConfig } from './config.mjs';
import { loadImportedHistory } from './history.mjs';
import { indexStatus } from './memory-index.mjs';
import { runFeedbackCommand } from './feedback/outbox.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { readLocalView } from './view.mjs';
import { deleteReports } from './reports.mjs';
import { readReportCommand, reportReaderAction, REPORT_READER_HELP } from './report-reader.mjs';
import { reportSettingsAction, runReportSettings, REPORT_SETTINGS_HELP } from './report-settings.mjs';
import { reportReadStates } from './telemetry.mjs';
import { inRoutineWords, whenItRuns } from './schedules.mjs';
import { HOBKIN_VERSION } from './version.mjs';
import { parseUiDrive, runUiDrive, UI_DRIVE_HELP, SETTINGS_DRIVE_HELP } from './ui-drive.mjs';
import { isNamedWork } from './work/named-commands.mjs';

const DAY_MS = 86400000;
const DEFAULT_TELEMETRY_DAYS = 30;
const DEFAULT_WINS_DAYS = 7;
const COMMANDS_WITH_WORDS = ['history', 'reports', 'work', 'learning', 'profile', 'decide', 'action', 'decisions', 'remind', 'remember', 'skill', 'routines', 'schedules', 'schedule', 'background', 'feedback', 'telemetry', 'models', 'canvas', 'guide'];
// A durable Hobkin's turn is inside Hobkin, so it passes words on with `hobkin tell`, never with these.
const NOT_IN_A_TURN = ['remember', 'remind', 'decide', 'action', 'session'];

export function parseArguments(args) {
  const values = [...args];
  const options = { command: 'status', root: resolve(defaultRoot()), explicitRoot: false, plain: false, args: [] };
  if (values[0] && !values[0].startsWith('-')) options.command = values.shift();
  // Report policy and the one-shot catch-up forms own their flags; only a single valid --home belongs to the outer parser.
  const reportWords = options.command === 'reports' ? values.filter((word, i) => word !== '--home' && values[i - 1] !== '--home') : [];
  if (options.command === 'reports' && (reportSettingsAction(reportWords) || reportWords[0] === 'catch-up')) {
    while (values.length) {
      const flag = values.shift();
      if (flag === '--home') {
        if (options.explicitRoot || !values[0] || values[0].startsWith('-')) throw Error('Invalid or duplicate --home.');
        options.root = resolve(values.shift());
        options.explicitRoot = true;
      } else options.args.push(flag);
    }
    return options;
  }
  // Model controls own their exact grammar. The legacy analytics parser remains unchanged.
  if (['tiers', 'providers', 'setup', 'usage'].includes(options.command) || options.command === 'models' && ['list','update','select','picker','help','--help','-h'].includes(values.find((word, i) => word !== '--home' && values[i-1] !== '--home'))) {
    while (values.length) {
      const word = values.shift();
      if (word === '--home') {
        if (options.explicitRoot || !values[0] || values[0].startsWith('-')) throw Error('Invalid or duplicate --home.');
        options.root = resolve(values.shift()); options.explicitRoot = true;
      } else options.args.push(word);
    }
    return options;
  }
  // Recovery command grammars own all flags except a single valid --home.
  if (options.command === 'directions' || options.command === 'backup') {
    while (values.length) {
      const flag = values.shift();
      if (flag === '--home') {
        if (options.explicitRoot || !values[0] || values[0].startsWith('-')) throw Error('Invalid or duplicate --home.');
        options.root = resolve(values.shift());
        options.explicitRoot = true;
      } else options.args.push(flag);
    }
    return options;
  }
  // History show is the exact read-only native destination, never durable Reopen.
  if (options.command === 'history' && values[0] === 'show') {
    if (!values[1] || values[1].startsWith('-')) throw Error('Usage: hobkin history show ID [--home directory]');
    options.command = 'open'; values[0] = 'history';
  }
  // `tell` takes `--home` and help before its recipient. After the recipient every word is the message as typed, flags and all.
  while (options.command === 'tell' && values.length) {
    const flag = values.shift();
    if (options.args.length) options.args.push(flag);
    else if (flag === '--home' && values[0] && !values[0].startsWith('-')) {
      options.root = resolve(values.shift());
      options.explicitRoot = true;
    } else if (flag === '--help' || flag === '-h') options.command = 'help';
    else if (flag.startsWith('-')) throw Error(`Unknown or incomplete option: ${flag}`);
    else options.args.push(flag);
  }
  // UI driving has a closed argument grammar; no unrelated global flags can be swallowed.
  while (([...presentationNouns, 'home', 'voice', 'ui', 'open', 'menu', 'window', 'alerts', 'update', 'reviews', 'chat', 'ludicrous', 'autoresearch', 'integrations', 'mcp', 'settings', 'agents', 'agent-schedules', 'questions', 'reminders', 'actions', 'workflows', 'skills', 'extensions'].includes(options.command) || options.command === 'canvas' && ['focus','status','action','--help','-h'].includes(options.args[0] ?? values[0])) && values.length) {
    const flag = values.shift();
    if (options.command === 'working-verbs' && options.args[0] === 'set' && options.args.length === 2) options.args.push(flag);
    else if ((options.command === 'questions' && ['--value','--typed','--revision','--step','--answers-json'].includes(flag) || options.command === 'open' && options.args[0] === 'work' && flag === '--draft' || flag === '--within' || options.command === 'actions' && flag === '--typed' || options.command === 'chat' && (flag === '--text' || options.args[0] === 'send' && ['--to', '--text-file', '--request-id'].includes(flag))) && values.length) options.args.push(flag, values.shift());
    else if (flag === '--home' && !options.explicitRoot && values[0] && !values[0].startsWith('-')) {
      options.root = resolve(values.shift());
      options.explicitRoot = true;
    } else options.args.push(flag);
  }
  // `worker` runs on another machine in the compute pool, with a home of its own that its own `--home` names, so every
  // word after it is its own (085-compute-pool).
  if (options.command === 'worker') options.args.push(...values.splice(0));
  // `proof` reads its own flags, such as `check <spec> --cfg file`, `memory` its own, such as `search <words> --kind
  // date`, `widgets` its own, such as `move <id> --after <id>`, `pool` its own, such as `pair <name> --ssh <host>`, and
  // `review` its JSON or `-` for standard input, and `link` its own words, such as `--price`, so only `--home` is taken here.
  while (['proof', 'memory', 'widgets', 'pool', 'review', 'link', 'dream', 'browser', 'digest'].includes(options.command) && values.length) {
    const flag = values.shift();
    if (flag === '--home' && values[0] && !values[0].startsWith('-')) {
      options.root = resolve(values.shift());
      options.explicitRoot = true;
    } else options.args.push(flag);
  }
  // Only the exact-selector Work forms own their flags. Leave the legacy Work parser intact.
  const workWords=values.filter((word,i)=>word!=='--home'&&values[i-1]!=='--home');
  const yoloControl = options.command === 'work' && workWords[0] === 'yolo' && workWords.length >= 3 && (['settings','propose','readiness'].includes(workWords[1]));
  let namedWork = false;
  while (values.length) {
    const flag = values.shift();
    if (options.command === 'work' && !options.args.length && !flag.startsWith('-')) namedWork = isNamedWork([flag, ...values]) || ['project', 'discover', 'setup', 'goal', 'change', 'metrics', 'try', 'build', 'checks', 'safety', 'verify', 'pulse'].includes(flag);
    if (namedWork && options.args[0] === 'change' && flag === '--note' && values.length) options.args.push(flag, values.shift());
    else if (flag === '--home' && values[0] && !values[0].startsWith('-')) {
      if(yoloControl&&options.explicitRoot)throw Error('Invalid or duplicate --home.');
      options.root = resolve(values.shift());
      options.explicitRoot = true;
    } else if (options.command === 'reports' && !options.args.length && ['--title','--cwd'].includes(flag)) {
      throw Error(`Unknown or incomplete option: ${flag}`);
    } else if ((yoloControl || namedWork && flag !== '--help' && flag !== '-h')
        || (options.command === 'reports' && (reportReaderAction(options.args[0]) || options.args[0] === 'catch-up'))
        || (options.command === 'routines' && ['marks','pick-mark','warm-disclosure','expand-warm','collapse-warm'].includes(options.args[0]))
        || (options.command === 'routines' && ['list','show','next','inspect','run','enable','disable','draft','delete','times','events','schedule','prompt','history','latest-report','scratch-memory','warm-memory','compiled-memory','row','timeline','sky','view','group','outcome'].includes(options.args[0]))) {
      options.args.push(flag);
    } else if (options.command === 'history' && options.args.length && flag.startsWith('-') && !['--help', '-h'].includes(flag)) {
      throw Error('Usage: hobkin history list | search TEXT [--home directory]');
    } else if (['--title', '--cwd'].includes(flag) && values[0] && !values[0].startsWith('-')) {
      options[flag.slice(2)] = values.shift();
    } else if (options.command === 'work' && ['--state', '--brief'].includes(flag) && values.length) {
      options[flag.slice(2)] = values.shift();
    } else if (['telemetry', 'wins', 'models'].includes(options.command) && flag === '--days' && values.length) {
      options.days = values.shift();
    } else if (options.command === 'models' && flag === '--explain') {
      options.explain = true;
    } else if (['remind', 'remember', 'decide'].includes(options.command) && flag === '--from' && values[0] && !values[0].startsWith('-')) {
      options.from = values.shift();
    } else if (options.command === 'remind' && flag === '--on' && values.length) {
      options.on = values.shift();
    } else if (options.command === 'decisions' && flag === '--typed' && values.length) {
      options.typed = values.shift();
    } else if (options.command === 'canvas' && flag === '--hobkin' && values[0] && !values[0].startsWith('-')) {
      options.hobkin = values.shift();
    } else if (options.command === 'skill' && flag === '--to' && values[0] && !values[0].startsWith('-')) {
      options.to = values.shift();
    } else if (flag === '--plain') {
      // Every status prints the saved state, so --plain changes nothing. Agents that still pass it get the same.
      options.plain = true;
    }
    else if (flag === '--keep' && options.command === 'session') options.keep = true;
    else if (flag === '--wake' && options.command === 'session') options.wake = true;
    else if (flag === '--approved' && options.command === 'session') options.approved = true;
    else if (['--engine', '--model', '--effort'].includes(flag) && options.command === 'session' && values[0] && !values[0].startsWith('-')) {
      options.selection ??= {};
      if (Object.hasOwn(options.selection, flag.slice(2))) throw Error(`Duplicate session option: ${flag}`);
      options.selection[flag.slice(2)] = values.shift();
    }
    else if (flag === '--tier' && options.command === 'session' && values[0] && !values[0].startsWith('-')) options.tier = values.shift();
    else if (flag === '--specialty' && options.command === 'session' && values[0] && !values[0].startsWith('-')) {
      if (options.specialty !== undefined) throw Error(`Duplicate session option: ${flag}`);
      options.specialty = values.shift();
    }
    else if (flag === '--replaces' && options.command === 'session' && values[0] && !values[0].startsWith('-')) options.replaces = values.shift();
    else if (flag === '--machine' && options.command === 'session' && values[0] && !values[0].startsWith('-')) options.machine = values.shift();
    else if (flag === '--needs' && options.command === 'session' && values[0] && !values[0].startsWith('-')) options.needs = values.shift().split(',').map(tool => tool.trim()).filter(Boolean);
    else if (flag === '--revision' && options.command === 'session' && values[0] && !values[0].startsWith('-')) options.revision = values.shift();
    else if (['--help', '-h'].includes(flag) && options.command === 'work') options.args.unshift('help');
    else if (['--auto', '--decline', '--goal'].includes(flag) && options.command === 'work') options.args.push(flag);
    else if (flag === '--help' || flag === '-h') options.command = options.command === 'session' ? 'session-help' : 'help';
    else if (flag === '--version' || flag === '-v') options.command = 'version';
    else if (COMMANDS_WITH_WORDS.includes(options.command) && (!flag.startsWith('-') || (options.command === 'canvas' && flag === '-'))) options.args.push(flag);
    else throw Error(`Unknown or incomplete option: ${flag}`);
  }
  // Without --engine, the model names a tier or specialty choice; effort is for the tier's own model.
  if (options.command === 'session' && options.selection && options.selection.engine === undefined) {
    const { model, effort } = options.selection;
    if (model !== undefined) options.model = model;
    if (effort !== undefined) options.effort = effort;
    delete options.selection;
  }
  return options;
}

/** What another process hands over goes only to a real workspace, so a wrong folder fails instead of starting one that no Hobkin reads. */
function workspaceRoot(requested) {
  loadConfig(requested);
  return resolveDataRoot(requested);
}

export async function main(args = process.argv.slice(2), output = process.stdout, dependencies = {}) {
  const options = parseArguments(args);
  if (NOT_IN_A_TURN.includes(options.command) && (dependencies.env ?? process.env).HOBKIN_TURN) {
    throw Error(`Inside a durable Hobkin's turn, hobkin ${options.command} is not for you. To pass words to the main Hobkin, run hobkin tell main.`);
  }
  if (options.command === 'version') {
    output.write(`Hobkin ${HOBKIN_VERSION}\n`);
    return 0;
  }
  if (options.command === 'help') {
    output.write(`Hobkin ${HOBKIN_VERSION}\n`);
    output.write('Usage: hobkin [command] [options]\n  version  print the version Hobkin runs\n  init | routines | status | history  [--home directory]\n  routines templates  list the routine templates setup offers, Hobkin\'s and yours from routines/templates, as JSON\n  reports [delete ID... | catch-up]  list the Reports inventory as JSON, delete by ID, or queue one short catch-up report over the unread ones\n  reports catch-up status [--json]  inspect one-shot queue, running state or its exact result without requesting work\n  reports list [--unread] [--title TEXT] [--routine ID] [--kind all|scheduled|done] [--category SLUG] [--json]  list matching report titles, IDs and read states, newest first\n  reports show ID [--short|--full] [--json]  read a saved report (full by default), without changing its read state\n  reports latest [--unread] [--short|--full] [--json]  read the newest matching report; takes the same title, routine, kind and category filters as list\n  dream [status | on | off | config | now [--foundation | --history [--days N | --all]] | undo [<id>]]  show dreaming status, turn dreaming on or off, queue a dream pass (or historical backfill), or undo a completed dream; dream config --help documents settings and open dream report|recalibration\n  telemetry [--days n]  print what happened in Hobkin as JSON, from this machine only, 30 days by default\n  telemetry <view> [--days n]  print one view of those events as JSON, such as questions, interruptions or presence; telemetry help lists them all\n  models list | update | select MODEL EFFORT --version HASH  inspect authenticated catalog, explicitly update, or select lead through native confirmation\n  tiers show | set | follow | slots | role  inspect or change future routing; tiers help lists details\n  providers show | configure claude-code|antigravity  inspect or change provider defaults\n  models report [--days n] [--explain]  compare local model outcomes and costs, 30 days by default (180 maximum); unused means completed with no decision in the window; dispatches and responses cannot be attributed to finished runs\n  telemetry upload [on | off | status]  share usage events with Hobkin\'s server (off by default), stop sharing, or see what goes where; local telemetry stays available either way\n  feedback [list | on | off | delete <id>]  list the feedback reports and their state, turn sending on or off, or delete a report here and on the server\n  wins [--days n]  print what got done each day as JSON: work merged, decisions made and the days in a row, 7 days by default\n  usage [--json | --widget] [--fresh]  print what is left of each subscription, Claude, OpenAI (through Pi) and Antigravity, in its five-hour and seven-day windows, without spending any of it\n  setup  check what Hobkin needs, change nothing, and say how to fix what is missing\n  skill [install [--to folder]]  print a skill that teaches other agents to work with Hobkin, or install it where agents load skills, ~/.pi/agent/skills by default\n  remind <text> --on YYYY-MM-DD [--from name]  save a reminder that Hobkin brings up on that day\n  remember <text> [--from name]  hand Hobkin\'s main agent a fact or preference to keep\n  decide [routine <id> | work <project> <item> | --from name]  file the question on stdin as JSON in Decisions\n  pending  print what is waiting on the user, across every routine and work mode, as JSON\n  work [help | status | start | stop | pause | resume | add | trigger | cancel | ...]  drive work mode; work help lists it all\n  proof check <spec.tla> [--cfg file] [--project slug] [--item id] [--head sha] [--workers n] [--minutes n]  parse a TLA+ spec with SANY, check its model with TLC and prove it with TLAPS when it has a proof, and record the run in proofs/\n  proof stop <id> | proof setup  stop a proof run, or download the pinned TLC into tools/tla\n  learning [on | off | clear <id> | clear all | answer <id> yes|later|no]  show what Hobkin learned, set it, remove lessons or answer a proposal\n  profile [name <text> | call <text> | email <text> | clear [name | call | email]]  show or set who the user is and what to call them\n  canvas show <url> | draw <file|-> | read | save [path] | close | guide  [--title text] [--hobkin id]  show a page or a drawing on a canvas, the main one or a durable Hobkin, by writing the files the running app follows; guide prints how to draw one, with no home needed\n  browser <open|read|click|fill|type|press|scroll|wait|screenshot|console|signin|batch|run|help> [...]  drive Hobkin\'s native Canvas browser directly from any agent or shell, including multi-command batching and Touch ID 1Password sign-in\n  link <address> [--title words] [--price words] [--note words] [--image address or file]  read a web page you are showing the user and keep its card, its picture, title and price, then print the Markdown line that draws it in your message\n  widgets [list | guide | add | change <id> | move <id> | remove <id> | try [<id>] | refresh <id> | reset]  read and change the widgets on Home, with add, change and try reading the widget as JSON on stdin; guide prints how to build one\n  guide [list | <topic>]  print the whole guide for something agents do now and then, with no home needed: canvas, widgets, pet, files-changed, work-mode, deploy or taste; list names them all\n  tell [main | <id>] [<words> | -]  inside a durable Hobkin\'s turn only: message the main Hobkin or another durable Hobkin, or with nothing after it, list who you can reach\n  review <map | code | show | show-code | note | again | open | action> <json | ->  inside the turn of a review\'s own agent only: read its review\'s map or a node\'s lines, move the user\'s view, keep a note on the review, request a fresh review, get a native Markdown link, or ask for a confirmed review action, with the arguments as one JSON object, or - to read it from stdin\n  background [list | start | status <id> | output <id> | stop <id> | restart <id>]  run once inside an authorized Claude Code or Antigravity agent; start takes JSON on stdin: command, optional name and optional completion note\n  schedule [list | make | cancel <id> | pause <id> | resume <id> | run <id>]  inside a Claude Code or Antigravity run: keep schedules for yourself, as the hobkin_schedule tool does, with make reading the schedule as JSON on stdin\n  memory [list [kind] | get <name> | search <words> [--kind kind] | add | change | forget <name> | restore <name> | suggest]  read what Hobkin remembers about the user, as the hobkin_recall tool does, never a private memory outside a durable Hobkin\'s turn; inside one, save too, with add and change reading the memory as JSON on stdin; suggest hands one to the main Hobkin from a run\n  session [--tier fast|mid|high|max | --specialty slug] [--model name] [--effort level] [--engine claude --model alias --effort level | --engine antigravity [--model slug] [--effort level]] [--title name] [--cwd directory] [--keep | --wake] [--approved] [--machine name|any [--needs tool,...] [--revision rev]]  hand the brief on stdin to an owned job on its tier or a configured local specialty, optionally overriding only this local Pi job\'s effort (also with --keep), or pin a local job or durable conversation (--keep) to Antigravity or Claude Code; session --help lists choices and host support; with --keep starts it as a durable Hobkin (following configured Antigravity/Claude Code tier overrides) that stays and waits for the user, and with --wake gives the main agent a turn when it ends; with --machine it runs on a paired machine in the compute pool instead, with the tools it needs there and, with --revision, the checkout\'s code at that commit, and its report comes back the same way\n  pool [list | pair [name] --ssh <destination> [--slots n] | pair <name> --ssh <destination> --code <code> [--slots n] [--remote-command <line>] | pair <name> --local <worker home> --code <code> [--slots n] | update <name> | slots <name> <n> | line <name> <0..64> | revoke <name> | remove <name> | refresh [name] | jobs | job <id> | cancel <id> | tick]  manage paired machines and capacity; choose per job with session --machine; pool help explains last-known availability and removal confirmation; open settings --section compute opens External compute\n  worker [init | op | show] [--home folder]  on another machine: make it a worker the Mac can pair with, as an unprivileged user, and answer the Mac\'s requests over SSH\n');
    output.write('  routines inspect ID  inspect an already open native routine and its visible occurrences\n  routines run|enable|disable ID  focus its exact native control (open routine ID first; requires your click)\n  routines outcome OP ID HANDOFF [--json]  passive receipt read, never executes a control\n  routines draft [--template ID|--repair ID] | delete ID [--confirm|--cancel]  unsent draft or native confirmation handoff\n  routines times ID | events ID  edit timing drafts; see routines times --help\n  routines schedule|prompt|history|latest-report|scratch-memory|warm-memory|compiled-memory ID [--json]  focus or scroll to exact mounted native detail headings (open routine ID first); never prints prompt or memory contents; latest-report returns the exact loaded report ID\n  routines row|timeline|sky ID [--json]  focus an exact unique target on the current All list (row) or Next-seven-days list/sky (timeline, sky); requires a mounted view\n  routines view [all|week] | routines group REF expand|collapse [--json]  inspect or use the mounted list controls; refs come from current journey\n  Headless alternatives: routines list|show|next|templates, or reports. Unsent routine context remains chat attach routine ID --to main:main\n  workflows help  read-only inventory and human-only native handoffs\n');
    output.write('  routines marks|warm-disclosure ID [--json]  discover exact painted routine controls\n  routines pick-mark|expand-warm|collapse-warm ID REF [--json]  select using a fresh discovered reference\n');
    output.write('  routines list | show ID | next [--days 7] [--json]  inspect native routines, upcoming occurrences and published report IDs without running them\n');
    output.write('  history list | search TEXT  discover earlier main and durable conversations by safe title or badge; requires running host. Private first-message titles are withheld.\n');
    output.write('  digest list | show NOTICE [--json]  read recorded digest notices without generating a new digest\n');
    output.write('  reports saved-run REPORT_ID [--json]  inspect a saved job’s steps without printing its private transcript; requires the running host\n');
    output.write(`  ${REPORT_SETTINGS_HELP}\n`);
    output.write('  autoresearch new|start|status|runs|resume  local Pi Autoresearch; see autoresearch --help.\n');
    output.write('  ludicrous status | tiers | check PROJECT | plan show RUN [--json]  inspect state, tiers, a folder or the running host’s published plan; never starts or approves work\n');
    output.write('  ludicrous preflight | plan | answers | go | resume | stop | follow  use ludicrous --help for exact arguments. Starting planners and approving a build are separate confirmed actions.\n');
    output.write((await import('./agent-commands.mjs')).AGENT_COMMANDS_HELP);
    output.write((await import('./integration-inventory.mjs')).INTEGRATION_INVENTORY_HELP);
    output.write((await import('./github-command.mjs')).GITHUB_COMMAND_HELP);
    output.write((await import('./mcp-command.mjs')).MCP_HELP);
    output.write('  settings list | get KEY [--live] | revision [--json]  inspect a saved preference, approved window selection, or current Work limits; privacy policy is separate\n');
    output.write('  settings close|back [--json] | settings sound preview [--json]  return to the recorded screen or preview the mounted Sound tile\n');
    output.write('  settings set KEY VALUE | reset KEY  (both: --if-version REV [--json])  save one supported preference and report whether the window applied it\n');
    output.write((await import('./directions-control.mjs')).DIRECTIONS_CONTROL_HELP);
    output.write(`  ${(await import('./backup-control.mjs')).BACKUP_CONTROL_HELP}\n`);
    output.write('  proof list [--project P] [--item I] [--json] | proof show RUN [--view summary|trace|graph|math] [--json]  inspect saved proof results without starting a check\n');
    output.write('  proof again RUN | proof trace RUN [--step N] | proof states RUN [--search TEXT] | proof math RUN [--definition D|--step N]\n  open proof RUN [--part run|graph|math [--failure|--step N|--definition D]] [--json]  open the exact native proof part; no check is started\n  open proof RUN --part graph [--view path|around|grouped] [--lens LABEL] [--search TEXT] [--state QUALIFIED]\n  open proof RUN --part math [--mode math|words|both] [--steps all|fewer]\n  open proof RUN --adjacent previous|next\n');
    output.write(PRESENTATION_SETTINGS_HELP);
    output.write(UI_DRIVE_HELP);
    output.write((await import('./review-verdict-contract.mjs')).REVIEW_VERDICT_HELP+'\n');
    output.write((await import('./question-window-contract.mjs')).QUESTION_HELP);
    output.write((await import('./reminder-window-contract.mjs')).REMINDER_HELP);
    output.write((await import('./decision-operator-contract.mjs')).DECISION_OPERATOR_HELP);
    output.write((await import('./chat-send.mjs')).CHAT_SEND_HELP);
    return 0;
  }
  if ((options.command === 'integrations' && options.args[0] === 'github') ||
      (options.command === 'open' && options.args[0] === 'integration' && options.args[1] === 'github')) {
    const { isGitHubOpen, runGitHubCommand } = await import('./github-command.mjs');
    if (options.command !== 'open' || isGitHubOpen(options.args)) {
      output.write(await runGitHubCommand(options.root, options.command, options.args));
      return 0;
    }
  }
  if (options.command === 'questions') {
    const { parseQuestionsArgs, QUESTION_HELP } = await import('./question-window-contract.mjs');
    let input;
    if (options.args.includes('--answers-json')) {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of dependencies.input ?? process.stdin) {
        const buffer = Buffer.from(chunk);
        bytes += buffer.byteLength;
        if (bytes > 4096) throw Error('Question answers input is too large.');
        chunks.push(buffer);
      }
      input = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks));
    }
    const parsed = parseQuestionsArgs(options.args,input);
    output.write(parsed.help ? QUESTION_HELP : await runUiDrive(options.root,parsed));
    return 0;
  }
  if (options.command === 'reminders') {
    const { runReminderCommand } = await import('./reminder-command.mjs');
    output.write(await runReminderCommand(options.root,options.args));
    return 0;
  }
  if (options.command === 'chat' && options.args.length === 1 && ['--help', '-h', 'help'].includes(options.args[0])) {
    output.write(UI_DRIVE_HELP);
    output.write((await import('./chat-send.mjs')).CHAT_SEND_HELP);
    return 0;
  }
  if (options.command === 'chat' && options.args[0] === 'turn') {
    const { runChatTurn } = await import('./chat-send.mjs');
    const result = await runChatTurn(options.root, options.args.slice(1));
    output.write(result.help ?? `${JSON.stringify(result.result)}\n`);
    return result.code;
  }
  if (options.command === 'chat' && ['send', 'steer', 'follow-up', 'stop', 'force', 'continue'].includes(options.args[0])) {
    const { runChatSend } = await import('./chat-send.mjs');
    const sent = await runChatSend(options.root, options.args.slice(1), { action: options.args[0] === 'send' ? undefined : options.args[0] });
    output.write(sent.help ?? `${JSON.stringify(sent.result)}\n`);
    return sent.code;
  }
  if (options.command === 'open' && options.args[0] === 'dream') {
    const { openDreamDestination } = await import('./dream/command.mjs');
    output.write(await openDreamDestination(options.root, options.args.slice(1)));
    return 0;
  }
  if (options.command === 'actions' && !['discuss','local-test','open','review','link'].includes(options.args[0])) {
    const {runDecisionOperator}=await import('./decision-operator-client.mjs');
    output.write(await runDecisionOperator(options.root,options.args));
    return 0;
  }
  if (options.command==='voice' && options.args[0]==='settings' && options.args.length>1 && options.args[1]!=='--json') {
    const { parseVoiceSettings, runVoiceSettings, VOICE_SETTINGS_HELP }=await import('./voice-settings.mjs');
    if(options.args.length===2&&['--help','-h','help'].includes(options.args[1])) {output.write(VOICE_SETTINGS_HELP);return 0;}
    const parsed=parseVoiceSettings(options.args.slice(1));
    output.write(parsed.action.kind==='voice-settings-focus'?await runUiDrive(options.root,parsed):await runVoiceSettings(options.root,parsed));
    return 0;
  }
  if (options.command === 'tool-color' || options.command === 'working-verbs') {
    const {parseStructuredArgs} = await import('./structured-preferences.mjs');
    const structured = parseStructuredArgs(options.command,options.args);
    if (structured) {
      const {runStructuredPreferences} = await import('./window-preferences.mjs');
      output.write(await runStructuredPreferences(options.root,structured));
      return 0;
    }
  }
  if (presentationNouns.includes(options.command) || (options.command === 'open' && ['stats','about'].includes(options.args[0]))) {
    const parsed = parseUiDrive(options.command,options.args);
    output.write(parsed.help ? PRESENTATION_SETTINGS_HELP : await runUiDrive(options.root,parsed));
    return 0;
  }
  if(options.command==='reviews') {
    const {parseReviewPrepareArgs,runReviewPrepare,REVIEW_PREPARE_HELP}=await import('./review-prepare-contract.mjs');
    const words=options.args;
    const {parseReviewVerdictArgs,runReviewVerdict,REVIEW_VERDICT_HELP}=await import('./review-verdict-contract.mjs');
    const {REVIEW_DETAIL_HELP}=await import('./review-detail-contract.mjs');
    if(!words.length || (words.length<=2 && ['help','--help','-h'].includes(words.at(-1)))) {
      const { reviewWorkspaceHelp }=await import('./review-workspace-contract.mjs');
      const { REVIEW_JOURNEY_HELP }=await import('./review-journey-contract.mjs');
      const family=words.length===2 ? words[0] : undefined;
      const help=family===undefined ? REVIEW_JOURNEY_HELP+reviewWorkspaceHelp()+REVIEW_DETAIL_HELP+REVIEW_VERDICT_HELP+'\n'+REVIEW_PREPARE_HELP+'\n'
        : family==='show' ? REVIEW_JOURNEY_HELP+REVIEW_DETAIL_HELP : ['code','evidence','proof','notes','discuss','ask','suggestion'].includes(family) ? REVIEW_DETAIL_HELP : ['preview','submit'].includes(family) ? REVIEW_VERDICT_HELP+'\n'
        : reviewWorkspaceHelp(family) ?? (['prepare','refresh','stop','make-stack'].includes(family) ? REVIEW_PREPARE_HELP+'\n'
        : ['list','show','story-start','story-next','layer-next','layer-prev','layer-select'].includes(family) ? REVIEW_JOURNEY_HELP : null);
      if(!help) throw Error('Unknown review action family. Use hobkin reviews --help.');
      output.write(help);return 0;
    }
    const verdict=parseReviewVerdictArgs(options.command,words);if(verdict){await runReviewVerdict(options.root,verdict,{output,env:dependencies.env??process.env});return 0;}
    const {parseSavedReviews,readSavedReviews}=await import('./review-saved.mjs');
    const saved=parseSavedReviews(options.command,words);if(saved){output.write(await readSavedReviews(options.root,saved));return 0;}
    const protectedReview=parseReviewPrepareArgs(options.command,words);
    if(protectedReview) {await runReviewPrepare(options.root,protectedReview,{output});return 0;}
  }
  if ((['window','alerts','update','reviews','skills','extensions'].includes(options.command) || options.command==='memory' && ['keep','edit','privacy','undo','control','now'].includes(options.args[0])) || options.command === 'voice' || options.command === 'home' || options.command === 'actions' || options.command === 'ui' || options.command === 'open' || options.command === 'menu' || options.command === 'chat' || options.command === 'canvas' && ['focus','status','action','--help','-h'].includes(options.args[0])) {
    const parsed = parseUiDrive(options.command, options.args);
    if(!parsed.help&&parsed.action.kind==='review-detail'&&(dependencies.env??process.env).HOBKIN_TURN)throw Error('Review operator details are for the user. Inside a review agent turn use hobkin review.');
    output.write(parsed.help ? UI_DRIVE_HELP : await runUiDrive(options.root, parsed));
    return 0;
  }
  if (options.command === 'autoresearch') {
    const { AUTORESEARCH_HELP, parseAutoresearchLaunch } = await import('./autoresearch-launch.mjs');
    const [op,...args] = options.args;
    if (!op || ['--help','-h','help'].includes(op)) { output.write(AUTORESEARCH_HELP); return 0; }
    if (op === 'new') {
      const parsed = await parseAutoresearchLaunch(args);
      output.write(await runUiDrive(options.root, parsed));
      if (!parsed.json) output.write('Native Start focused. Nothing has started; review the folder, tier and goal, then press Start yourself.\n');
    } else if (op === 'start') {
      const { runExperimentStart } = await import('./experiment-start.mjs');
      output.write(await runExperimentStart(options.root,args));
    } else if (['status','runs','resume'].includes(op)) {
      const [id,...flags] = args;
      if (!/^(?:durable:)?[a-f0-9]{8}$/.test(id ?? '') || new Set(flags).size !== flags.length || flags.some(flag => !['--json',...(op!=='resume'?['--all']:[])].includes(flag))) throw Error('Invalid Autoresearch conversation command.');
      output.write(await runUiDrive(options.root,parseUiDrive('open',['autoresearch',id,...(op==='resume'?['--resume']:flags.includes('--all')?['--all']:[]),...(flags.includes('--json')?['--json']:[])])));
    } else throw Error('Unknown Autoresearch command. Run hobkin autoresearch --help.');
    return 0;
  }
  if (options.command === 'ludicrous') {
    const { runLudicrousInspect } = await import('./ludicrous/inspector.mjs');
    output.write(await runLudicrousInspect(options.root, options.args));
    return 0;
  }
  if (options.command === 'guide') {
    const { runGuideCommand } = await import('./guide.mjs');
    // A guide is the same for every home, so it prints with none.
    output.write(runGuideCommand(options.args));
    return 0;
  }
  if (options.command === 'setup') {
    if(options.args.length){const parsed=parseUiDrive('setup',options.args);output.write(parsed.help?UI_DRIVE_HELP:await runUiDrive(options.root,parsed));return 0;}
    const { printSetup } = await import('./setup.mjs');
    return printSetup(options.root, output, dependencies);
  }
  if (options.command === 'agents' && options.args[0] === 'layout') {
    const parsed = parseUiDrive('agents', options.args);
    output.write(parsed.help ? UI_DRIVE_HELP : await runUiDrive(options.root, parsed));
    return 0;
  }
  if (options.command === 'agents' || options.command === 'agent-schedules') {
    const { writeAgentCommand, writeAgentSchedules } = await import('./agent-commands.mjs');
    return options.command === 'agent-schedules' ? writeAgentSchedules(options.root, options.args, output) : writeAgentCommand(options.root, options.args, output);
  }
  if (options.command === 'mcp' || (options.command === 'integrations' && options.args[0] === 'mcp')) {
    const { runMcpCommand } = await import('./mcp-command.mjs');
    output.write(await runMcpCommand(options.root, options.command === 'mcp' ? options.args : options.args.slice(1)));
    return 0;
  }
  if (options.command === 'integrations') {
    const { runIntegrationInventory } = await import('./integration-inventory.mjs');
    output.write(await runIntegrationInventory(options.root, options.args));
    return 0;
  }
  if (options.command === 'skill') {
    const { installSkill, skillText } = await import('./skill.mjs');
    const action = options.args.join(' ');
    if (action === 'install') output.write(installSkill({ to: options.to }));
    else if (!action && !options.to) output.write(skillText());
    else throw Error('Usage: hobkin skill [install [--to <skills folder>]]');
    return 0;
  }
  if (options.command === 'directions') {
    const { runDirectionsControl } = await import('./directions-control.mjs');
    output.write(await runDirectionsControl(options.root, options.args, { env: dependencies.env ?? process.env, stdin: dependencies.stdin ?? process.stdin }));
    return 0;
  }
  if (options.command === 'backup') {
    const { runBackupControl } = await import('./backup-control.mjs');
    output.write(await runBackupControl(options.root, options.args, { env: dependencies.env ?? process.env }));
    return 0;
  }
  if (options.command === 'settings') {
    if (options.args[0] === 'close' || options.args[0] === 'back' || options.args[0] === 'sound') {
      const parsed = parseUiDrive('settings', options.args);
      output.write(parsed.help ? SETTINGS_DRIVE_HELP : await runUiDrive(options.root, parsed));
      return 0;
    }
    const { runWindowPreferences } = await import('./window-preferences.mjs');
    output.write(await runWindowPreferences(options.root, options.args));
    return 0;
  }
  if (options.command === 'remind' || options.command === 'remember') {
    const { remember, remind } = await import('./inbox.mjs');
    const handOver = options.command === 'remind' ? remind : remember;
    const root = workspaceRoot(options.root);
    // A run Hobkin started says so in its environment, and its `remember` is a suggestion (057-shared-memory).
    const saved = handOver(root, { words: options.args, on: options.on, from: options.from }, undefined, { env: dependencies.env ?? process.env });
    output.write(`${JSON.stringify(saved, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'learning') {
    const { runLearningCommand } = await import('./learning/commands.mjs');
    const result = runLearningCommand(options.root, options.args);
    output.write(typeof result === 'string' ? result : `${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'profile') {
    const { runProfileCommand } = await import('./profile.mjs');
    output.write(`${JSON.stringify(runProfileCommand(options.root, options.args), null, 2)}\n`);
    return 0;
  }
  if (options.command === 'decide') {
    const { runDecideCommand } = await import('./decisions.mjs');
    const root = workspaceRoot(options.root);
    const input = dependencies.input ?? process.stdin;
    const filed = await runDecideCommand(root, options.args, input, Date.now(), options.from);
    output.write(`${JSON.stringify(filed, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'canvas') {
    const { runCanvasCommand } = await import('./canvas.mjs');
    // The guide is the same for every canvas and every home, so it prints with no home at all.
    const root = options.args.join(' ') === 'guide' ? undefined : workspaceRoot(options.root);
    const result = await runCanvasCommand(root, options.args, { hobkin: options.hobkin, title: options.title, input: dependencies.input, env: dependencies.env });
    output.write(typeof result.text === 'string' ? result.text : `${JSON.stringify(result)}\n`);
    return 0;
  }
  if (options.command === 'browser') {
    const { runBrowserCommand } = await import('./browser.mjs');
    const isHelp = !options.args.length || options.args[0] === 'help' || options.args[0] === '--help' || options.args[0] === '-h';
    // Preference status observes the selected workspace and resolves its saved data separately.
    const isPreferenceStatus = options.args.filter(word => word !== '--json').join(' ') === 'preference status';
    const root = isHelp ? undefined : isPreferenceStatus ? options.root : resolveDataRoot(options.root);
    const result = await runBrowserCommand(root, options.args, { env: dependencies.env, input: dependencies.input, fetchImpl: dependencies.fetch, configuredHome: options.root });
    output.write(result.text);
    return 0;
  }
  if (options.command === 'link') {
    const { runLinkCommand } = await import('./link.mjs');
    const result = await runLinkCommand(workspaceRoot(options.root), options.args, dependencies.link);
    output.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'widgets') {
    const { runWidgetsCommand } = await import('./widgets.mjs');
    const result = await runWidgetsCommand(workspaceRoot(options.root), options.args, { input: dependencies.input, env: dependencies.env });
    output.write(typeof result.text === 'string' ? result.text : `${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'tell') {
    const { runTellCommand } = await import('./hobkin-tell.mjs');
    // The home of the running Hobkin, which a durable Hobkin's turn is given as HOBKIN_HOME.
    const result = await runTellCommand(resolveDataRoot(options.root), options.args, { env: dependencies.env, input: dependencies.input });
    output.write(`${JSON.stringify(result)}\n`);
    return 0;
  }
  if (options.command === 'review') {
    const { runReviewCommand } = await import('./review-command.mjs');
    // Inside a durable Hobkin's turn it asks the running Hobkin of HOBKIN_HOME, whose host answers for that Hobkin's review alone.
    const result = await runReviewCommand(resolveDataRoot(options.root), options.args, { env: dependencies.env, input: dependencies.input });
    output.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'memory') {
    const { runMemoryCommand, MEMORY_USAGE } = await import('./memory-command.mjs');
    if(options.args.length===1&&['help','--help','-h'].includes(options.args[0])) {
      const { MEMORY_DRIVE_HELP }=await import('./memory-drive-contract.mjs');
      const { MEMORY_NOW_DRIVE_HELP }=await import('./memory-now-drive-contract.mjs');
      output.write(`${MEMORY_USAGE}\n${MEMORY_DRIVE_HELP}  ${MEMORY_NOW_DRIVE_HELP}\n`);
      return 0;
    }
    // Inside a durable Hobkin's turn it asks the running Hobkin of HOBKIN_HOME; anywhere else it reads the home itself.
    const result = await runMemoryCommand(resolveDataRoot(options.root), options.args, { env: dependencies.env, input: dependencies.input });
    output.write(`${result.text}\n`);
    return 0;
  }
  if (options.command === 'schedule' || options.command === 'background') {
    const { runScheduleCommand, runBackgroundCommand, BACKGROUND_USAGE } = await import('./agent-schedule-command.mjs');
    if (options.command === 'background' && options.args.length === 1 && options.args[0] === 'help') {
      output.write(`${BACKGROUND_USAGE}\n`);
      return 0;
    }
    const run = options.command === 'background' ? runBackgroundCommand : runScheduleCommand;
    const result = await run(resolveDataRoot(options.root), options.args, { env: dependencies.env, input: dependencies.input });
    output.write(`${JSON.stringify(result)}\n`);
    return 0;
  }
  if (options.command === 'action') {
    const { runActionCommand } = await import('./decisions.mjs');
    const root = workspaceRoot(options.root);
    const input = dependencies.input ?? process.stdin;
    const result = await runActionCommand(root, options.args, input);
    output.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'decisions') {
    const root = workspaceRoot(options.root);
    // `rules` lists what the user settled for good, and `always <id> [value]` answers a card and keeps that answer as a rule (075).
    if (options.args[0] === 'rules') {
      const { runRulesCommand } = await import('./standing-rules.mjs');
      output.write(`${JSON.stringify(runRulesCommand(root, options.args.slice(1)), null, 2)}\n`);
      return 0;
    }
    const { markAlways } = await import('./decisions.mjs');
    const args = options.args[0] === 'always' ? markAlways(root, options.args.slice(1)) : options.args;
    const { runDecisionsCommand } = await import('./answer.mjs');
    const result = await runDecisionsCommand(root, args, { typed: options.typed });
    output.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'action') {
    const { runActionCommand } = await import('./decisions.mjs');
    output.write(`${JSON.stringify(await runActionCommand(options.root, options.args, dependencies.input ?? process.stdin), null, 2)}\n`);
    return 0;
  }
  if (options.command === 'digest') {
    const { readDigestCommand } = await import('./digest-reader.mjs');
    return readDigestCommand(options.root, options.args, output);
  }
  if (options.command === 'pending') {
    const { readPending } = await import('./pending-read.mjs');
    const { total, groups } = readPending(options.root);
    output.write(`${JSON.stringify({ total, groups }, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'session-help') {
    const { sessionHelp } = await import('./session.mjs');
    output.write(sessionHelp(resolveDataRoot(options.root)));
    return 0;
  }
  if (options.command === 'session') {
    const { readBrief, startSession } = await import('./session.mjs');
    const { TIER_NEEDED } = await import('./tiers.mjs');
    if (!options.tier && !options.specialty && !options.selection?.engine) throw Error(`${TIER_NEEDED} In specialists mode use --specialty <slug> instead.`);
    const brief = await readBrief(dependencies.input ?? process.stdin);
    const started = await startSession({ root: resolveDataRoot(options.root), title: options.title, cwd: options.cwd, brief, keep: options.keep, wake: options.wake, approved: options.approved, tier: options.tier, specialty: options.specialty, model: options.model, replaces: options.replaces, effort: options.effort, selection: options.selection, env: dependencies.env, machine: options.machine, needs: options.needs, revision: options.revision });
    output.write(`${JSON.stringify(started, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'pool') {
    const { runPoolCommand } = await import('./pool/pool-command.mjs');
    return runPoolCommand(resolveDataRoot(options.root), options.args, { input: dependencies.input ?? process.stdin, output });
  }
  if (options.command === 'worker') {
    const { runWorkerCommand } = await import('./pool/worker-command.mjs');
    return runWorkerCommand(options.args, { input: dependencies.input ?? process.stdin, output, env: dependencies.env ?? process.env });
  }
  if (options.command === 'proof') {
    const { runProofCommand } = await import('./proof/commands.mjs');
    const [verb] = options.args;
    const inspect = !verb || ['list', 'show', 'trace', 'states', 'math', 'help', '--help', '-h'].includes(verb);
    return runProofCommand(inspect ? options.root : resolveDataRoot(options.root), options.args, output, { signals: dependencies.signals });
  }
  if (options.command === 'work') {
    if(options.args[0]==='yolo' && options.args.length>=3 && ['settings','propose','readiness'].includes(options.args[1])) {
      if(options.args[1]==='readiness') {
        const {runYoloReadiness}=await import('./work/yolo-readiness-command.mjs');
        return await runYoloReadiness(options.args,{root:options.root,output}) ?? 0;
      }
      const {runYoloSettings,YOLO_SETTINGS_HELP}=await import('./work/yolo-settings-command.mjs');
      if(options.args.length===3&&['--help','-h'].includes(options.args[2])){output.write(YOLO_SETTINGS_HELP);return 0;}
      return await runYoloSettings(options.args,{root:options.root,output}) ?? 0;
    }
    const { printWorkCommand } = await import('./work/commands.mjs');
    return printWorkCommand(options, output, dependencies.input ?? process.stdin);
  }
  if (options.command === 'dream') {
    const { readDream, requestDream, setDream, undoDream } = await import('./dream.mjs');
    const [action = 'status', ...rest] = options.args;
    if (['help', '-h', '--help'].includes(action) || (action === 'config' && rest.length === 1 && ['help', '--help', '-h'].includes(rest[0]))) {
      const { DREAM_CONFIG_HELP } = await import('./dream/command.mjs');
      output.write(DREAM_CONFIG_HELP);
      return 0;
    }
    const home = workspaceRoot(options.root);
    if (action === 'config') {
      const { dreamConfig } = await import('./dream/command.mjs');
      output.write(`${JSON.stringify(await dreamConfig(options.root, rest), null, 2)}\n`);
      return 0;
    }
    if (action === 'status' && !rest.length) {
      output.write(`${JSON.stringify(readDream(home), null, 2)}\n`);
      return 0;
    }
    if ((action === 'on' || action === 'off') && !rest.length) {
      output.write(`${JSON.stringify(setDream(home, { enabled: action === 'on' }), null, 2)}\n`);
      return 0;
    }
    if (action === 'now') {
      let mode = 'incremental';
      let days = 30;
      const usage = 'Usage: hobkin dream now [--foundation | --history [--days N | --all]]';
      if (rest.length === 1 && rest[0] === '--foundation') {
        mode = 'foundation'; days = null;
      } else if (rest.length === 1 && rest[0] === '--all') {
        mode = 'history'; days = null;
      } else if (rest[0] === '--history') {
        mode = 'history';
        if (rest.length === 2 && rest[1] === '--all') days = null;
        else if (rest.length === 3 && rest[1] === '--days' && Number.isInteger(Number(rest[2])) && Number(rest[2]) >= 1) days = Number(rest[2]);
        else if (rest.length !== 1) throw Error(usage);
      } else if (rest.length) throw Error(usage);
      output.write(`${JSON.stringify(requestDream(home, { mode, days }), null, 2)}\n`);
      return 0;
    }
    if (action === 'undo' && rest.length <= 1) {
      output.write(`${JSON.stringify(undoDream(home, rest[0]), null, 2)}\n`);
      return 0;
    }
    throw Error('Usage: hobkin dream [status | on | off | config | now [--foundation | --history [--days N | --all]] | undo [<id>]]');
  }
  if (options.command === 'reports') {
    if (reportSettingsAction(options.args)) {
      output.write(await runReportSettings(options.root, options.args));
      return 0;
    }
    if (reportReaderAction(options.args[0])) return readReportCommand(options.root, options.args, output);
    if (options.args[0] === 'help' && options.args.length === 1) {
      output.write(`Usage: hobkin ${REPORT_READER_HELP}\n  reports catch-up  queue one catch-up; does not report completion\n  reports catch-up status [--json]  inspect one-shot state or exact result\n  ${REPORT_SETTINGS_HELP}\n`);
      return 0;
    }
    const inventory = () => readLocalView(options.root).reports;
    if (!options.args.length) {
      // Whether each was read comes from the reads themselves, not from the copy the running Hobkin last saved (069-report-catch-up).
      const states = reportReadStates(resolveDataRoot(options.root));
      const reports = inventory().map(({ readState, ...report }) => ({ ...report, read: states.get(report.id) ?? 'unread' }));
      output.write(`${inRoutineWords(JSON.stringify(reports, null, 2))}\n`);
      return 0;
    }
    const [action, ...ids] = options.args;
    if (action === 'catch-up' && options.plain) throw Error('Usage: hobkin reports catch-up [status [--json] | config ...]');
    if (action === 'catch-up' && ids[0] === 'status' && (ids.length === 1 || ids.length === 2 && ids[1] === '--json')) {
      const { catchUpRequestStatus } = await import('./catch-up-request.mjs');
      output.write(`${JSON.stringify(catchUpRequestStatus(options.root), null, 2)}\n`);
      return 0;
    }
    if (action === 'catch-up' && !ids.length) {
      const { requestCatchUp } = await import('./catch-up.mjs');
      output.write(`${JSON.stringify(requestCatchUp(options.root), null, 2)}\n`);
      return 0;
    }
    if (action !== 'delete' || !ids.length) throw Error('Usage: hobkin reports [delete ID... | catch-up [status]]');

    const before = inventory();
    const known = new Set(before.map(report => report.id));
    const unknown = ids.filter(id => !known.has(id));
    if (unknown.length) throw Error(`Unknown report IDs; nothing deleted: ${unknown.join(', ')}`);

    deleteReports(options.root, ids);
    const result = {
      deleted: [...new Set(ids)],
      before: before.length,
      after: inventory().length,
    };
    output.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'wins') {
    const days = Number(options.days ?? DEFAULT_WINS_DAYS);
    if (!Number.isInteger(days) || days < 1) throw Error('Usage: hobkin wins [--days n]');

    const { winsReport } = await import('./work/wins.mjs');
    output.write(`${JSON.stringify(winsReport(resolveDataRoot(options.root), { days }), null, 2)}\n`);
    return 0;
  }
  if (options.command === 'usage') {
    const { runUsageCommand } = await import('./plan-usage.mjs');
    output.write(await runUsageCommand(resolveDataRoot(options.root), options.args));
    return 0;
  }
  if (options.command === 'feedback') {
    const result = await runFeedbackCommand(workspaceRoot(options.root), options.args, { fetch: dependencies.fetch });
    output.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'providers') {
    const parsed=parseUiDrive('providers',options.args);if(parsed){output.write(parsed.help?UI_DRIVE_HELP:await runUiDrive(options.root,parsed));return 0;}
    const { runProviderDefaults } = await import('./provider-defaults.mjs');
    output.write(await runProviderDefaults(options.root, options.args));
    if(!options.args.length||options.args.length===1&&['help','--help'].includes(options.args[0])){
      const { SETUP_SIGNIN_HELP }=await import('./setup-signin-contract.mjs');output.write(`${SETUP_SIGNIN_HELP}\n`);
    }
    return 0;
  }
  if(options.command==='models'&&options.args[0]==='picker'){const parsed=parseUiDrive('models',options.args);output.write(parsed.help?UI_DRIVE_HELP:await runUiDrive(options.root,parsed));return 0;}
  if (options.command === 'tiers' && options.args.length === 1 && options.args[0] === 'models') {
    const { tierModelsNow } = await import('./agent-choices/index.mjs');
    output.write(`${await tierModelsNow(resolveDataRoot(options.root))}\n`);
    return 0;
  }
  if (options.command === 'tiers' || options.command === 'models' && ['list','update','select','help','--help','-h'].includes(options.args[0])) {
    const { parseModelControl, runModelControl, MODEL_CONTROL_HELP } = await import('./model-controls.mjs');
    const helpTokens = ['--help','-h','help'];
    const isModelHelp = options.command === 'models' && (
      options.args.length === 1 && helpTokens.includes(options.args[0]) ||
      options.args.length === 2 && ['list','update','select'].includes(options.args[0]) && helpTokens.includes(options.args[1])
    );
    const isTierHelp = options.command === 'tiers' && (
      !options.args.length || helpTokens.includes(options.args[0]) ||
      options.args.length === 2 && helpTokens.includes(options.args[1])
    );
    if (isModelHelp || isTierHelp) {
      if (options.command === 'models' && ['help','--help','-h'].includes(options.args[0])) {
        const { REPORT_USAGE } = await import('./models-report.mjs');
        const { MODEL_PICKER_HELP }=await import('./model-picker-window-contract.mjs');
        output.write(`${MODEL_CONTROL_HELP}\n${REPORT_USAGE}\n${MODEL_PICKER_HELP}\n`);
      } else {
        const { TEAMS_SLOT_HELP } = await import('./teams-slot-control.mjs');
        output.write(`${MODEL_CONTROL_HELP}\n${TEAMS_SLOT_HELP}\n`);
      }
      return 0;
    }
    let parsed;
    if (options.command === 'tiers' && ['slots','role'].includes(options.args[0])) {
      const { parseTeamsSlotArgs, TEAMS_SLOT_HELP } = await import('./teams-slot-control.mjs');
      parsed = parseTeamsSlotArgs(options.args);
      if (parsed.help) { output.write(`${TEAMS_SLOT_HELP}\n`); return 0; }
    } else parsed = parseModelControl(options.command, options.args);
    output.write(await runModelControl(options.root, parsed.request, parsed.json));
    return 0;
  }
  if (options.command === 'models') {
    const { modelsReport, formatModelsReport, REPORT_USAGE } = await import('./models-report.mjs');
    const days = Number(options.days ?? DEFAULT_TELEMETRY_DAYS);
    if (options.args.length !== 1 || options.args[0] !== 'report' || !Number.isInteger(days) || days < 1) throw Error(REPORT_USAGE);
    output.write(formatModelsReport(modelsReport(resolveDataRoot(options.root), { days }), { explain: options.explain }));
    return 0;
  }
  if (options.command === 'telemetry' && options.args[0] === 'upload') {
    const { runUploadCommand, UPLOAD_USAGE } = await import('./telemetry/sender.mjs');
    if (options.days !== undefined) throw Error(UPLOAD_USAGE);

    const result = runUploadCommand(workspaceRoot(options.root), options.args.slice(1));
    output.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (options.command === 'telemetry' && options.args.length) {
    const { telemetryHelp, telemetryView, VIEW_USAGE } = await import('./telemetry/views.mjs');
    const [view, ...extra] = options.args;
    const days = Number(options.days ?? DEFAULT_TELEMETRY_DAYS);
    if (extra.length || !Number.isInteger(days) || days < 1) throw Error(VIEW_USAGE);

    if (view === 'help') output.write(telemetryHelp(DEFAULT_TELEMETRY_DAYS));
    else output.write(`${JSON.stringify(telemetryView(resolveDataRoot(options.root), view, { days }), null, 2)}\n`);
    return 0;
  }
  if (options.command === 'telemetry') {
    const days = Number(options.days ?? DEFAULT_TELEMETRY_DAYS);
    if (!Number.isInteger(days) || days < 1) throw Error('Usage: hobkin telemetry [--days n]');

    const { UsageLedger } = await import('./usage.mjs');
    const { eventRollup, readEvents } = await import('./events.mjs');
    const { landedRecords, scoreboard } = await import('./work/scoreboard.mjs');
    const dataRoot = resolveDataRoot(options.root);
    const since = Date.now() - days * DAY_MS;
    const history = readEvents(dataRoot);
    const events = history.filter(event => Date.parse(event.at) >= since);
    const landed = landedRecords(dataRoot).filter(({ at }) => Date.parse(at) >= since);
    output.write(`${inRoutineWords(JSON.stringify({ ...eventRollup(events, UsageLedger.read(dataRoot), history), scoreboard: scoreboard(events, landed) }, null, 2))}\n`);
    return 0;
  }
  if (options.command === 'history') {
    if (options.args.length) {
      const { readHistory } = await import('./history-discovery.mjs');
      output.write(await readHistory(options.root, options.args));
      return 0;
    }
    output.write(`${JSON.stringify(loadImportedHistory(options.root), null, 2)}\n`);
    return 0;
  }
  if (options.command === 'workflows') {
    const {runWorkflows}=await import('./workflows.mjs');
    output.write(await runWorkflows(options.root,options.args));
    return 0;
  }
  if (options.command === 'routines' && ['marks','pick-mark','warm-disclosure','expand-warm','collapse-warm'].includes(options.args[0])) {
    const {parseRoutineExactArgs}=await import('./routine-exact-contract.mjs');
    output.write(await runUiDrive(options.root,parseRoutineExactArgs(options.args)));
    return 0;
  }
  if (options.command === 'routines' && ['times','events'].includes(options.args[0])) {
    const {runRoutineTiming,ROUTINE_TIMING_HELP}=await import('./routine-timing.mjs');
    output.write(options.args.length===2 && ['--help','-h'].includes(options.args[1]) ? `${ROUTINE_TIMING_HELP}\n` : await runRoutineTiming(options.root,options.args));
    return 0;
  }
  if (options.command === 'routines' && options.args[0] === 'outcome') {
    const {parseRoutineOutcomeArgs}=await import('./routine-outcome-contract.mjs');
    output.write(await runUiDrive(options.root,parseRoutineOutcomeArgs(options.args)));
    return 0;
  }
  if (options.command === 'routines' && ['draft','delete'].includes(options.args[0])) {
    const {parseRoutineDefinitionArgs}=await import('./routine-definition-contract.mjs');
    output.write(await runUiDrive(options.root,parseRoutineDefinitionArgs(options.args)));
    return 0;
  }
  if (options.command === 'routines' && ['inspect','run','enable','disable','schedule','prompt','history','latest-report','scratch-memory','warm-memory','compiled-memory','row','timeline','sky','view','group'].includes(options.args[0])) {
    const {parseRoutineWindowArgs}=await import('./routine-window-contract.mjs');
    output.write(await runUiDrive(options.root,parseRoutineWindowArgs(options.args)));
    return 0;
  }
  if (options.command === 'routines' && ['list', 'show', 'next'].includes(options.args[0])) {
    const { runRoutineReader } = await import('./routine-reader.mjs');
    output.write(await runRoutineReader(options.root, options.args));
    return 0;
  }
  // `schedules` is the command's old name, and agents can still have it in their memory.
  if (['routines', 'schedules'].includes(options.command) && options.args.length) {
    if (options.args.join(' ') !== 'templates') throw Error('Usage: hobkin routines [templates]');
    const { listTemplates } = await import('./routine-templates.mjs');
    output.write(`${JSON.stringify(listTemplates(resolveDataRoot(options.root)), null, 2)}\n`);
    return 0;
  }
  if (!['init', 'routines', 'schedules', 'status'].includes(options.command)) throw Error(`Unknown command: ${options.command}`);
  if (options.command === 'init') initialize(options.root, { legacySources: options.explicitRoot ? [] : legacySources() });
  const snapshot = readLocalView(options.root);
  const { config, schedules, counts, errors, usage } = snapshot;
  output.write(`Hobkin · ${options.root}\nDaily ${counts.daily} · Weekly ${counts.weekly} · Monthly ${counts.monthly} · Once ${counts.once} · Migrated ${counts.compatibility ?? 0}${counts.annual ? ` · Annual ${counts.annual}` : ''}\n`);
  output.write(`Main ${config.main.effort} · ${config.main.model ?? 'configured default'} · ${config.main.cwd}\n`);
  output.write(`Background ${config.background.harness} · ${config.background.effort} · ${config.background.model ?? 'configured default'}\n`);
  if (config.launcher) output.write(`Launcher ${config.launcher.command.join(' ')}${config.launcher.managedExtensions ? ' · managed extensions' : ''}\n`);
  output.write(`Initialized ${config.initializedAt} · Main not connected · $${usage.usd.toFixed(4)} estimated (${usage.coverage})\n`);
  output.write(`${indexStatus(resolveDataRoot(options.root))}\n`);
  if (snapshot.savedAt) output.write(`Saved view ${snapshot.savedAt}; not a liveness check\n`);
  for (const item of schedules) {
    const state = item.enabled ? 'enabled' : 'paused';
    const listing = `${state}  ${item.cadence}/${item.id}  ${item.title}  ${whenItRuns(item)}`;
    output.write(`${listing.trimEnd()}\n`);
  }
  for (const error of errors) {
    output.write(`Invalid ${error.path}: ${error.message}\n`);
  }
  return errors.length ? 1 : 0;
}

/** A new person's first failures are about setup, and `/setup` cannot help before Hobkin opens, so these name the command that can. */
export function failureLine({ message, code, path }) {
  const noWorkspace = code === 'ENOENT' && String(path).endsWith('config.json');
  const needsSetup = noWorkspace || message.includes('No models available');
  const failure = noWorkspace ? 'This folder has no Hobkin workspace yet.' : message;
  const nextStep = needsSetup ? 'Run hobkin setup to see what is missing and how to fix it.\n' : '';
  return `Hobkin: ${failure}\n${nextStep}`;
}

if (import.meta.main) {
  main().then(code => { process.exitCode = code; }).catch(error => {
    process.stderr.write(failureLine(error));
    if (error.diagnostics) process.stderr.write(`${JSON.stringify(error.diagnostics, null, 2)}\n`);
    process.exitCode = 1;
  });
}
