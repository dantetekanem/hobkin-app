import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';

const screens = ['home', 'reports', 'routines', 'actions', 'work', 'settings', 'integrations'];
export const UI_DRIVE_HELP = `  ui state [--json] [--home directory]  show the live Hobkin window state\n  ui read [--within REF] [--json] [--home directory]  inspect visible controls without focusing the window\n  ui click REF [--json] [--home directory]  activate a visible reviewed navigation-only ref (not arbitrary clicks)\n  open ${screens.join('|')} [--json] [--home directory]  navigate the live window and report its acknowledged destination\n`;
const timeoutMs = 8000;
const opaqueRef = value => typeof value === 'string' && value.length >= 1 && value.length <= 256 && !/[^\x21-\x7e]/.test(value);
const semanticId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const failures = new Set(['no-window', 'ambiguous-window', 'stale', 'unavailable', 'invalid', 'timeout']);

export function parseUiDrive(command, args) {
  const words = [...args];
  if (words.length === 1 && ['help', '--help', '-h'].includes(words[0])) return { help: true };
  const operation = words.shift();
  if (words.length === 1 && ['--help', '-h'].includes(words[0]) && (command === 'open' ? screens.includes(operation) : ['state', 'read', 'click'].includes(operation))) return { help: true };
  const invalid = () => { throw Error('Invalid UI command. Run hobkin ui --help or hobkin open --help.'); };
  const action = command === 'open' ? { kind: 'open', screen: operation } : { kind: operation };
  if (command === 'open' ? !screens.includes(operation) : !['state', 'read', 'click'].includes(operation)) invalid();
  if (action.kind === 'click') {
    const ref = words.shift();
    if (!opaqueRef(ref) || ref === '--json' || ref === '--home' || ref === '--help' || ref === '-h') invalid();
    action.ref = ref;
  }
  let json = false;
  while (words.length) {
    const flag = words.shift();
    if (flag === '--json' && !json) json = true;
    else if (flag === '--within' && action.kind === 'read' && !Object.hasOwn(action, 'within') && opaqueRef(words[0])) action.within = words.shift();
    else invalid();
  }
  return { action, json };
}

async function hostAddress(root) {
  let address;
  try { address = JSON.parse(await readFile(join(root, 'client', 'host.json'), 'utf8')); }
  catch (error) {
    if (error?.code === 'ENOENT') throw Error('Hobkin is not running in the selected home. Open Hobkin first.');
    throw Error('Invalid Hobkin host address file.');
  }
  if (!Number.isInteger(address?.port) || address.port < 1 || address.port > 65535 || typeof address.token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(address.token)) throw Error('Invalid Hobkin host address file.');
  return address;
}

/** Project only the expected receipt fields. Never put arbitrary server properties or error messages in shell output. */
function receipt(body, token, controlsRequired = false, strict = false) {
  const invalid = () => { throw Error('Invalid UI receipt from Hobkin host.'); };
  const text = value => {
    if (typeof value !== 'string' || value.includes(token) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) invalid();
    return value;
  };
  const id = value => { if (!semanticId.test(text(value))) invalid(); return value; };
  const ref = value => { if (!opaqueRef(text(value))) invalid(); return value; };
  const nullable = value => value === null ? null : id(value);
  const label = value => { if (!text(value).length || value.length > 128) invalid(); return value; };
  const boolean = value => { if (typeof value !== 'boolean') invalid(); return value; };
  if (body?.ok !== true || !body.view || !Number.isSafeInteger(body.view.revision) || body.view.revision < 0) invalid();
  const { view } = body;
  const keys = (record, ...allowed) => Object.keys(record).length === allowed.length && allowed.every(key => Object.hasOwn(record, key));
  const fields = ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection'];
  if (strict && (!keys(body, 'ok', 'windowId', 'home', 'view') || (!keys(view, ...fields) && !keys(view, ...fields, 'controls')))) invalid();
  const result = { ok: true, windowId: id(body.windowId), home: text(body.home), view: {
    screen: id(view.screen), revision: view.revision, visible: boolean(view.visible), focus: nullable(view.focus), overlay: nullable(view.overlay), selection: nullable(view.selection),
  } };
  if (controlsRequired && !Object.hasOwn(view, 'controls')) invalid();
  if (Object.hasOwn(view, 'controls')) {
    if (!Array.isArray(view.controls) || view.controls.length > 128) invalid();
    const refs = new Set();
    result.view.controls = view.controls.map(control => {
      if (!control || typeof control !== 'object') invalid();
      const checked = { ref: ref(control.ref), role: id(control.role), label: label(control.label), disabled: boolean(control.disabled) };
      if (strict && (!keys(control, 'ref', 'role', 'label', 'disabled') || refs.has(checked.ref) || !checked.label.trim())) invalid();
      refs.add(checked.ref);
      return checked;
    });
  }
  return result;
}

export async function runUiDrive(root, { action, json }) {
  const { port, token } = await hostAddress(root);
  let canonicalHome;
  try { canonicalHome = await realpath(root); }
  catch { throw Error('Could not resolve the selected Hobkin home.'); }
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/ui/run`, {
      method: 'POST', redirect: 'manual', signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(canonicalHome) },
      body: JSON.stringify({ v: 1, action }),
    });
  } catch {
    if (signal.aborted) throw Error('UI request timed out; no retry was made.');
    throw Error('Could not reach the running Hobkin host.');
  }
  if (response.status >= 300 && response.status < 400) throw Error('UI request refused a redirect.');
  if ([401, 403].includes(response.status)) throw Error('Hobkin host authentication failed.');
  let body;
  try { body = await response.json(); }
  catch {
    if (signal.aborted) throw Error('UI request timed out; no retry was made.');
    if (!response.ok) throw Error(`UI request failed (HTTP ${response.status}).`);
    throw Error('Invalid UI receipt from Hobkin host.');
  }
  if (body?.ok === false && typeof body.error?.message === 'string' && failures.has(body.error.code)) throw Error(`UI request failed (${body.error.code}).`);
  if (!response.ok) throw Error(`UI request failed (HTTP ${response.status}).`);
  const result = receipt(body, token, action.kind === 'read', action.kind === 'click');
  if (result.home !== canonicalHome) throw Error('UI receipt belongs to a different home.');
  if (action.kind === 'open' && result.view.screen !== action.screen) throw Error('UI request did not acknowledge the requested screen.');
  if (action.kind === 'open' && !result.view.visible) throw Error('UI requested screen is not visible.');
  if (action.kind === 'click') {
    if (!result.view.visible) throw Error('UI click destination is not visible.');
    if (result.view.overlay !== null) throw Error('UI click destination is covered by an overlay.');
    if (!screens.includes(result.view.screen)) throw Error('Invalid UI click destination.');
  }
  if (json) return `${JSON.stringify(result)}\n`;
  const { view } = result;
  const lines = [`${view.screen} (${view.visible ? 'visible' : 'hidden'}, revision ${view.revision})`, `Window: ${result.windowId}  Home: ${result.home}`, `Focus: ${view.focus ?? 'none'}  Overlay: ${view.overlay ?? 'none'}  Selection: ${view.selection ?? 'none'}`];
  for (const control of view.controls ?? []) lines.push(`${control.ref}  ${control.role}  ${control.label}${control.disabled ? ' (disabled)' : ''}`);
  return `${lines.join('\n')}\n`;
}
