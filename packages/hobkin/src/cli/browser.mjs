import { browserChromeControls, formatBrowserChrome, isBrowserChromeAction } from './browser-chrome-contract.mjs';
import { runUiDrive } from './ui-drive.mjs';
import { isRoutineLookup, ROUTINE_LOOKUP_IDLE_MS } from './routine-browser.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const USAGE = `Usage: hobkin browser [options] <command> [args]

Control Hobkin's native browser. An opted-in routine uses its own temporary browser,
not a conversation's Canvas. Its browserOrigins list limits navigation to approved sites.
Start with read: compact text with clickable refs, no image. Use read --all for the tree,
read --within <css> for a region, or screenshot when text is not enough.
Click the visible field, then type. Use signin for credentials.
For downloads, click the site’s download control and check \`downloads --wait\`.
Isolated routine browsers cannot download files.
Stop at human verification or an automation block; leave the Canvas open for the user.
Close the task’s browser as soon as navigation ends, even with partial results.
Leave it open only for a requested preview, active handoff or required stop.
Close it after handoff when permitted. Never close unrelated windows.

Global options:
  --hobkin <id>   Target a durable Hobkin's canvas (auto-detected from HOBKIN_TURN)
  --main          Target the main chat canvas
  --json          Return structured JSON instead of compact text

Web page commands operate on the shown page; page refs are not native Hobkin toolbar controls.
App controls (use --main or --hobkin ID):
  toolbar status | address | password | file | permissions | dismiss-choices | dismiss-status
    Inspect, focus the address for the human, identify unavailable or human-only controls, or dismiss local notices.
  preference status                      Read saved agent browser opt-in and observed live main guidance; not a tool grant.
  hobkin open settings --section browser   Focus the user-operated Settings switch.
  hobkin canvas status --owner main|durable:ID   Discover Open in the browser (external); use canvas action with the returned revision.

Web page commands:
  open <url | /path | ~/path>             Open an http/https URL or local file/folder in the canvas
  read [--all | --text | --within <css>]  Read controls+refs+coords (default), text, or screen-reader tree
  click <target | --xy x,y> [flags]       Click element or coords (--right, --double, --triple, --middle, --mod k1,k2)
  dblclick <target | --xy x,y> [--mod k]  Double-click element or coordinates
  rightclick <target | --xy x,y>          Right-click element or coordinates
  hover <target | --xy x,y>               Hover over element or coordinates
  type <text> [--on <target>]             Insert at the caret (target or already focused field)
  fill <target> <text>                    Replace the whole field value (text, date, range slider)
  paste [text] [--on <t>] [--file <p>...] Paste text and/or local files/images into the page
  check <target> | uncheck <target>       Idempotently check or uncheck a checkbox, radio, or switch
  press <key> [--hold ms] [--repeat N] [--delay ms]  Send key/chord (Enter, Command+a, ArrowLeft+Space); hold or burst
  select <target> <opt> | --options a,b   Select native dropdown option(s) by label or value
  upload [target] [files...] [--dir]      Attach local file(s)/folder to input or upload button (omit files for Mac picker)
  drop <target | --xy x,y> <files...>     Drop local file(s) onto an HTML5 dropzone (--dir for folder)
  drag <from> <to> | --dx N --dy M | --from x,y --to x,y  Drag with optional --position, --steps, --mode auto|native|html5
  scroll [flags]                          --by <px> --dx <px> --to top|bottom|<target> --xy <x,y>
  wait <ms | --text s | --on t | --url g> Wait for condition or milliseconds
  dialog [status|accept|dismiss] [--text] Inspect, accept/dismiss, or pre-arm JS alert/confirm/prompt dialogs
  downloads [--wait] [--timeout ms]       List tracked Canvas downloads (with saved paths) or wait for active ones
  screenshot [--annotate | --full | --on] Capture native PNG (viewport, annotated refs, full page, or element)
  pdf [--out <path>]                      Export current page as a multi-page PDF
  zoom [in | out | reset | status | 1.25] Read or change native page zoom (0.25–3.0)
  find <text> [--prev] [--case] | --clear Find and highlight text in page
  pages [list | focus <id> | close <id>]  List, switch to, or close managed popup windows (main, p1, ...)
  console                                 Read recent console logs and page errors
  signin [--item <name|id>] [--submit]    1Password Touch ID auto sign-in (secret-free)
  back | forward | reload | close         Navigation & close
  handoff                                 Routine only: stop automation and show the page for the user
  batch '<cmd1>' '<cmd2>' ...             Run many commands in ONE fast native batch call
  run <json | ->                          Run raw JSON step or steps array (from arg or stdin)
  help                                    Print this guide
`;

function parseCoords(raw, flag) {
  const parts = String(raw ?? '').split(',').map(v => Number(v.trim()));
  if (parts.length !== 2 || !parts.every(n => Number.isFinite(n) && n >= 0)) {
    throw Error(`${flag} expects non-negative x,y coordinates (e.g. 615,500).`);
  }
  return parts;
}

function parseIntOpt(raw, flag) {
  const n = Number(raw);
  if (!Number.isInteger(n)) throw Error(`${flag} expects a whole number.`);
  return n;
}

function parseNumOpt(raw, flag) {
  const n = Number(raw);
  if (!Number.isFinite(n)) throw Error(`${flag} expects a finite number.`);
  return n;
}

function isLocalPathToken(token) {
  const s = String(token ?? '').trim();
  return s.startsWith('/') || s.startsWith('~/') || s === '~' || /^file:\/\//i.test(s);
}

/** Splits a single quoted command string passed to `batch` into argv tokens. */
export function tokenizeCommand(line) {
  const tokens = [];
  let cur = '';
  let quote = null;
  let escape = false;
  for (const ch of line) {
    if (escape) {
      cur += ch;
      escape = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (quote) throw Error(`Unclosed quote in batch command: ${line}`);
  if (cur.length) tokens.push(cur);
  return tokens;
}

const READ_VALUE_FLAGS = new Set([
  'within', 'xy', 'mod', 'modifiers', 'on', 'repeat', 'delay', 'hold', 'by', 'dx', 'dy',
  'to', 'from', 'url', 'ms', 'item', 'button', 'clicks', 'file', 'files', 'options',
  'position', 'steps', 'mode', 'out', 'path', 'timeout', 'level', 'id', 'direction',
]);
const VALUE_FLAGS = new Set([...READ_VALUE_FLAGS, 'text']);

/** Parses one subcommand's tokens (without global flags) into a single BrowserStep object. */
export function parseStepTokens(tokens) {
  if (!tokens.length) throw Error('Empty browser command.');
  const [verb, ...rest] = tokens;
  const pos = [];
  const flags = {};
  const repeatedFiles = [];
  const takesValue = verb === 'read' ? READ_VALUE_FLAGS : VALUE_FLAGS;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--') {
      pos.push(...rest.slice(i + 1));
      break;
    }
    if (!arg.startsWith('--') || arg === '--') {
      pos.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    let val;
    if (eq >= 0) {
      val = arg.slice(eq + 1);
    } else if (takesValue.has(key)) {
      if (i + 1 >= rest.length) throw Error(`Missing value for --${key}.`);
      val = rest[++i];
    } else {
      val = true;
    }
    if (key === 'file' && typeof val === 'string') {
      repeatedFiles.push(val);
    }
    flags[key] = val;
  }

  const modifiers = () => {
    const raw = flags.mod ?? flags.modifiers;
    if (!raw) return undefined;
    return String(raw).split(',').map(s => s.trim()).filter(Boolean);
  };

  const collectFiles = (extraPos = []) => {
    const list = [...repeatedFiles];
    if (typeof flags.files === 'string') {
      list.push(...flags.files.split(',').map(s => s.trim()).filter(Boolean));
    }
    for (const item of extraPos) {
      if (item) list.push(String(item));
    }
    return list;
  };

  switch (verb) {
    case 'open':
    case 'goto': {
      if (typeof flags.file === 'string') return { do: 'open', file: flags.file };
      const target = pos[0] ?? flags.url;
      if (!target) throw Error('Usage: hobkin browser open <url | /path | ~/path>');
      if (isLocalPathToken(target)) return { do: 'open', file: String(target) };
      return { do: 'open', url: String(target) };
    }
    case 'read': {
      const step = { do: 'read' };
      if (flags.all) step.what = 'all';
      else if (flags.text) step.what = 'text';
      else if (flags.elements) step.what = 'elements';
      else if (pos[0] && ['all', 'text', 'elements'].includes(pos[0])) step.what = pos[0];
      if (flags.within) step.within = String(flags.within);
      return step;
    }
    case 'click':
    case 'dblclick':
    case 'rightclick':
    case 'hover': {
      const step = { do: verb };
      if (flags.xy) {
        const [x, y] = parseCoords(flags.xy, '--xy');
        step.x = x;
        step.y = y;
      } else if (pos[0] || flags.on) {
        step.on = String(flags.on ?? pos[0]);
      } else {
        throw Error(`Usage: hobkin browser ${verb} <target | --xy x,y>`);
      }
      if (verb === 'click') {
        if (flags.right) step.button = 'right';
        else if (flags.middle) step.button = 'middle';
        else if (flags.button) step.button = String(flags.button);
        if (flags.double) step.clicks = 2;
        else if (flags.triple) step.clicks = 3;
        else if (flags.clicks !== undefined) step.clicks = parseIntOpt(flags.clicks, '--clicks');
      }
      const mods = modifiers();
      if (mods?.length && verb !== 'hover') step.modifiers = mods;
      return step;
    }
    case 'fill': {
      const target = flags.on ?? pos[0];
      const text = flags.text !== undefined ? String(flags.text) : pos.slice(flags.on ? 0 : 1).join(' ');
      if (!target) throw Error('Usage: hobkin browser fill <target> <text>');
      return { do: 'fill', on: String(target), text };
    }
    case 'type': {
      const text = flags.text !== undefined ? String(flags.text) : pos.join(' ');
      if (!text) throw Error('Usage: hobkin browser type <text> [--on <target>]');
      return { do: 'type', text, ...(flags.on ? { on: String(flags.on) } : {}) };
    }
    case 'paste': {
      const files = collectFiles();
      const text = flags.text !== undefined ? String(flags.text) : (pos.length ? pos.join(' ') : undefined);
      if (text === undefined && !files.length) {
        throw Error('Usage: hobkin browser paste [text] [--on <target>] [--file <path>...]');
      }
      return {
        do: 'paste',
        ...(flags.on ? { on: String(flags.on) } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(files.length ? { files } : {}),
      };
    }
    case 'check':
    case 'uncheck': {
      const target = flags.on ?? pos[0];
      if (!target) throw Error(`Usage: hobkin browser ${verb} <target>`);
      return { do: verb, on: String(target) };
    }
    case 'press':
    case 'key': {
      const key = pos[0];
      if (!key) throw Error('Usage: hobkin browser press <key> [--hold ms] [--repeat N] [--delay ms]');
      return {
        do: 'press',
        key,
        ...(flags.repeat !== undefined ? { repeat: parseIntOpt(flags.repeat, '--repeat') } : {}),
        ...(flags.delay !== undefined ? { delayMs: parseIntOpt(flags.delay, '--delay') } : {}),
        ...(flags.hold !== undefined ? { holdMs: parseIntOpt(flags.hold, '--hold') } : {}),
      };
    }
    case 'select': {
      const target = flags.on ?? pos[0];
      if (typeof flags.options === 'string') {
        const options = flags.options.split(',').map(s => s.trim()).filter(Boolean);
        if (!target || !options.length) throw Error('Usage: hobkin browser select <target> --options a,b');
        return { do: 'select', on: String(target), options };
      }
      const option = pos.slice(flags.on ? 0 : 1).join(' ');
      if (!target || !option) throw Error('Usage: hobkin browser select <target> <option>');
      return { do: 'select', on: String(target), option };
    }
    case 'drag': {
      const extra = {
        ...(flags.position ? { position: String(flags.position) } : {}),
        ...(flags.steps !== undefined ? { dragSteps: parseIntOpt(flags.steps, '--steps') } : {}),
        ...(flags.mode ? { mode: String(flags.mode) } : {}),
      };
      if (flags.from) {
        if (!flags.to) throw Error('Coordinate drag requires both --from x,y and --to x,y.');
        const [x, y] = parseCoords(flags.from, '--from');
        const [toX, toY] = parseCoords(flags.to, '--to');
        return { do: 'drag', x, y, toX, toY, ...extra };
      }
      if (flags.dx !== undefined || flags.dy !== undefined) {
        const target = flags.on ?? pos[0];
        if (!target) throw Error('Usage: hobkin browser drag <target> --dx <px> [--dy <px>]');
        return {
          do: 'drag',
          on: String(target),
          ...(flags.dx !== undefined ? { dx: parseNumOpt(flags.dx, '--dx') } : {}),
          ...(flags.dy !== undefined ? { dy: parseNumOpt(flags.dy, '--dy') } : {}),
          ...extra,
        };
      }
      if (flags.to) {
        const target = flags.on ?? pos[0];
        if (!target) throw Error('Usage: hobkin browser drag <from> --to <target | x,y>');
        if (/^\s*\d+(?:\.\d+)?\s*,\s*\d+(?:\.\d+)?\s*$/.test(String(flags.to))) {
          const [toX, toY] = parseCoords(flags.to, '--to');
          return { do: 'drag', on: String(target), toX, toY, ...extra };
        }
        return { do: 'drag', on: String(target), to: String(flags.to), ...extra };
      }
      const from = flags.on ?? pos[0];
      const to = pos[flags.on ? 0 : 1];
      if (!from || !to) throw Error('Usage: hobkin browser drag <from> <to> | --from x,y --to x,y | <from> --dx N --dy M');
      return { do: 'drag', on: String(from), to: String(to), ...extra };
    }
    case 'upload': {
      let target = flags.on ? String(flags.on) : undefined;
      let extraPos = pos;
      if (!target && pos.length) {
        if (!isLocalPathToken(pos[0])) {
          target = pos[0];
          extraPos = pos.slice(1);
        }
      }
      const files = collectFiles(extraPos);
      if (!target && !files.length) throw Error('Usage: hobkin browser upload [target] [files...] [--dir]');
      return {
        do: 'upload',
        ...(target ? { on: target } : {}),
        ...(files.length ? { files } : {}),
        ...(flags.dir || flags.directory ? { directory: true } : {}),
      };
    }
    case 'drop': {
      let step = { do: 'drop' };
      let extraPos = pos;
      if (flags.xy) {
        const [x, y] = parseCoords(flags.xy, '--xy');
        step.x = x;
        step.y = y;
      } else if (flags.on) {
        step.on = String(flags.on);
      } else if (pos.length) {
        step.on = pos[0];
        extraPos = pos.slice(1);
      } else {
        throw Error('Usage: hobkin browser drop <target | --xy x,y> <files...> [--dir]');
      }
      const files = collectFiles(extraPos);
      if (!files.length) throw Error('Usage: hobkin browser drop <target | --xy x,y> <files...> [--dir]');
      step.files = files;
      if (flags.dir || flags.directory) step.directory = true;
      return step;
    }
    case 'scroll': {
      const step = { do: 'scroll' };
      if (flags.by !== undefined) step.by = parseIntOpt(flags.by, '--by');
      if (flags.dx !== undefined) step.dx = parseIntOpt(flags.dx, '--dx');
      if (flags.to !== undefined) step.to = String(flags.to);
      else if (pos[0] && ['top', 'bottom'].includes(pos[0])) step.to = pos[0];
      else if (pos[0] && /^-?\d+$/.test(pos[0])) step.by = parseIntOpt(pos[0], 'pixels');
      if (flags.xy) {
        const [x, y] = parseCoords(flags.xy, '--xy');
        step.x = x;
        step.y = y;
      }
      return step;
    }
    case 'wait': {
      if (flags.text !== undefined) return { do: 'wait', text: String(flags.text) };
      if (flags.on !== undefined) return { do: 'wait', on: String(flags.on) };
      if (flags.url !== undefined) return { do: 'wait', url: String(flags.url) };
      if (flags.ms !== undefined) return { do: 'wait', ms: parseIntOpt(flags.ms, '--ms') };
      if (pos[0] && /^\d+$/.test(pos[0])) return { do: 'wait', ms: parseIntOpt(pos[0], 'ms') };
      throw Error('Usage: hobkin browser wait <ms | --text s | --on target | --url glob>');
    }
    case 'screenshot':
    case 'shot': {
      return {
        do: 'screenshot',
        ...(flags.annotate ? { annotate: true } : {}),
        ...(flags.full ? { full: true } : {}),
        ...(flags.on ? { on: String(flags.on) } : {}),
      };
    }
    case 'pdf': {
      const outPath = flags.out ?? flags.path ?? pos[0];
      return {
        do: 'pdf',
        ...(outPath ? { path: String(outPath) } : {}),
      };
    }
    case 'dialog': {
      const action = pos[0] ? String(pos[0]).toLowerCase() : 'status';
      const text = flags.text !== undefined ? String(flags.text) : (pos.length > 1 ? pos.slice(1).join(' ') : undefined);
      return {
        do: 'dialog',
        action,
        ...(text !== undefined ? { text } : {}),
      };
    }
    case 'downloads': {
      return {
        do: 'downloads',
        ...(flags.wait ? { wait: true } : {}),
        ...(flags.timeout !== undefined ? { timeoutMs: parseIntOpt(flags.timeout, '--timeout') } : {}),
      };
    }
    case 'zoom': {
      if (flags.level !== undefined) return { do: 'zoom', level: parseNumOpt(flags.level, '--level') };
      const arg = pos[0];
      if (!arg) return { do: 'zoom', action: 'status' };
      if (['in', 'out', 'reset', 'status'].includes(arg.toLowerCase())) {
        return { do: 'zoom', action: arg.toLowerCase() };
      }
      return { do: 'zoom', level: parseNumOpt(arg, 'zoom') };
    }
    case 'find': {
      if (flags.clear) return { do: 'find', clear: true };
      const text = flags.text !== undefined ? String(flags.text) : pos.join(' ');
      if (!text) throw Error('Usage: hobkin browser find <text> [--prev] [--case] | --clear');
      return {
        do: 'find',
        text,
        ...(flags.prev || flags.direction === 'prev' ? { direction: 'prev' } : {}),
        ...(flags.case || flags['case-sensitive'] ? { caseSensitive: true } : {}),
      };
    }
    case 'pages': {
      const action = pos[0] ? String(pos[0]).toLowerCase() : 'list';
      const id = flags.id ?? pos[1];
      return {
        do: 'pages',
        action,
        ...(id ? { id: String(id) } : {}),
      };
    }
    case 'console':
    case 'back':
    case 'forward':
    case 'reload':
    case 'handoff':
    case 'close':
      return { do: verb };
    case 'signin':
    case 'login':
      return {
        do: 'signin',
        ...(flags.item ? { item: String(flags.item) } : pos[0] ? { item: pos.join(' ') } : {}),
        ...(flags.submit ? { submit: true } : {}),
      };
    default:
      throw Error(`Unknown browser command: ${verb}. Run \`hobkin browser help\`.`);
  }
}

async function readStream(input) {
  const chunks = [];
  for await (const chunk of input) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** Parses `hobkin browser ...` argv into `{ help }` or `{ target, json, Hobkin, main, input }`. */
export async function parseBrowserArgs(args, inputStream = process.stdin) {
  const rest = [];
  let target = 'canvas';
  let json = false;
  let hobkin;
  let main = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--canvas') target = 'canvas';
    else if (arg === '--json') json = true;
    else if (arg === '--main') main = true;
    else if (arg === '--hobkin' && i + 1 < args.length) hobkin = args[++i];
    else if (arg.startsWith('--hobkin=')) hobkin = arg.slice('--hobkin='.length);
    else rest.push(arg);
  }

  if (!rest.length || rest[0] === 'help' || rest[0] === '--help' || rest[0] === '-h') {
    return { help: true };
  }

  if (rest[0] === 'toolbar') {
    if (rest.length !== 2 || !['status', ...browserChromeControls].includes(rest[1]) || main === Boolean(hobkin)) throw Error('Usage: hobkin browser --main|--hobkin ID toolbar status | address | password | file | permissions | dismiss-choices | dismiss-status');
    return { help: false, nativeHandoff: rest[1], target, json, hobkin, main };
  }
  if (rest[0] === 'preference') {
    if (rest.length !== 2 || rest[1] !== 'status' || main || hobkin) throw Error('Usage: hobkin browser preference status [--json]');
    return { help: false, preferenceStatus: true, json };
  }
  const [cmd, ...cmdArgs] = rest;
  if (cmd === 'batch') {
    if (!cmdArgs.length) throw Error("Usage: hobkin browser batch '<cmd1>' '<cmd2>' ...");
    const steps = cmdArgs.map(line => parseStepTokens(tokenizeCommand(line)));
    return { help: false, target, json, hobkin, main, input: { target, steps, ...(json ? { json: true } : {}) } };
  }

  if (cmd === 'run') {
    const raw = cmdArgs[0] === '-' || !cmdArgs.length ? await readStream(inputStream) : cmdArgs.join(' ');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw Error('`hobkin browser run` expects valid JSON (a step object or array of steps).');
    }
    const body = Array.isArray(parsed)
      ? { target, steps: parsed, ...(json ? { json: true } : {}) }
      : { target, ...parsed, ...(json ? { json: true } : {}) };
    return { help: false, target: body.target ?? target, json: Boolean(body.json), hobkin, main, input: body };
  }

  const step = parseStepTokens(rest);
  return { help: false, target, json, hobkin, main, input: { target, ...step, ...(json ? { json: true } : {}) } };
}

/** Sends the parsed browser command directly to the running Hobkin host over loopback HTTP. */
export async function runBrowserCommand(root, args, { env = process.env, input = process.stdin, fetchImpl = fetch, configuredHome } = {}) {
  const parsed = await parseBrowserArgs(args, input);
  if (parsed.help) return { text: USAGE };
  const routineToken = env.HOBKIN_ROUTINE_BROWSER;
  if (routineToken !== undefined && (!routineToken || parsed.main || parsed.hobkin !== undefined)) {
    throw Error('An authorized routine can only use its own browser. Omit --main and --hobkin.');
  }
  if (parsed.preferenceStatus) {
    const { runBrowserPreferenceStatus } = await import('./browser-preference.mjs');
    return runBrowserPreferenceStatus(root, { json: parsed.json });
  }
  if (parsed.nativeHandoff) {
    const owner = parsed.hobkin !== undefined ? `durable:${parsed.hobkin}` : 'main';
    const status = {kind:'browser-chrome',op:'status',owner};
    if (!isBrowserChromeAction(status)) throw Error('Invalid native Canvas owner.');
    const nativeRoot = configuredHome ?? root;
    const observed = JSON.parse(await runUiDrive(nativeRoot, {action:status,json:true}, fetchImpl));
    const chrome = observed.view.browserChrome;
    if (parsed.nativeHandoff === 'status' || chrome.controls.find(row => row.id === parsed.nativeHandoff)?.state === 'unavailable') {
      return {text: parsed.json ? `${JSON.stringify(observed)}\n` : `${formatBrowserChrome(status,chrome)}\n`};
    }
    const dismissal = parsed.nativeHandoff === 'dismiss-choices' || parsed.nativeHandoff === 'dismiss-status';
    const action = {kind:'browser-chrome',op:dismissal ? 'dismiss' : 'handoff',owner,control:parsed.nativeHandoff,revision:chrome.revision};
    const result = JSON.parse(await runUiDrive(nativeRoot, {action,json:true},fetchImpl));
    if (result.windowId !== observed.windowId) throw Error('Native Canvas window changed. No retry was made.');
    return {text: parsed.json ? `${JSON.stringify(result)}\n` : `${formatBrowserChrome(action,result.view.browserChrome)}\n`};
  }

  let host;
  try {
    host = JSON.parse(await readFile(join(root, 'client', 'host.json'), 'utf8'));
  } catch {
    throw Error('Hobkin is not running (no client/host.json found). Open Hobkin first.');
  }
  if (!Number.isInteger(host?.port) || typeof host?.token !== 'string' || !host.token) {
    throw Error('Hobkin host address file is incomplete.');
  }

  const payload = routineToken ? { input: parsed.input, routineToken } : {
    input: parsed.input,
    ...(parsed.hobkin ? { hobkin: parsed.hobkin } : {}),
    ...(parsed.main ? { main: true } : {}),
    ...(!parsed.main && !parsed.hobkin && env.HOBKIN_TURN ? { turnToken: env.HOBKIN_TURN } : {}),
    ...(!parsed.main && !parsed.hobkin && env.HOBKIN_RUN ? { runId: env.HOBKIN_RUN } : {}),
  };

  let response;
  try {
    response = await fetchImpl(`http://127.0.0.1:${host.port}/browser/run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${host.token}`,
      },
      // Bun's default 5-minute socket idle timeout would cancel a patient lookup during backoff.
      ...(routineToken && isRoutineLookup(parsed.input.steps ?? [parsed.input]) ? { timeout: ROUTINE_LOOKUP_IDLE_MS } : {}),
      body: JSON.stringify(payload),
    });
  } catch (error) {
    throw Error(`Could not reach running Hobkin host: ${error instanceof Error ? error.message : String(error)}`);
  }

  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw Error(`Hobkin host answered ${response.status}: ${text.slice(0, 300)}`);
  }
  if (!response.ok || body.ok === false) {
    throw Error(String(body.text || body.error || `Browser command failed (${response.status}).`));
  }
  return { text: `${String(body.text ?? '').replace(/\n$/, '')}\n` };
}
