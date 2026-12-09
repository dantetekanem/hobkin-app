import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';
import { runUiDrive } from './ui-drive.mjs';

export const INTEGRATION_INVENTORY_HELP = `  integrations list [--active|--paused] [--json]  list the live desktop integration catalog
  integrations show ID [--json]  inspect one integration
  integrations capabilities ID [--json]  inspect declared, available, and currently observed window capabilities
  integrations enable|disable ID [--preview] [--json]  inspect or request a runtime change; approval required for changes
  integrations controls ID --screen SCREEN [--json]  observe declared controls of the currently mounted reviewed screen
  integrations choose ID REF --screen SCREEN [--json]  use an offered navigation-only reference; human-only controls cannot be invoked
  integrations menu show|hide ID --screen SCREEN [--json]  request a per-screen menu preference
  Reviewed controls require the exact already open screen (open integration ID --screen SCREEN). Read does not navigate; choose uses a fresh opaque reference; neither operation invokes integration commands or accepts input values. Screen reports and acknowledgments come from the reviewed frame, not its DOM.
  Integration commands accept --home directory. Capabilities read the host and, if attestable, the current visible window; never open or focus it. Otherwise window facts remain unobserved.
`;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const integrationId = /^[a-z][a-z0-9-]{0,31}$/;
const workflowName = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const help = ['help', '--help', '-h'];
const commandError = () => { throw Error('Invalid integrations command. Run hobkin integrations --help.'); };

export function parseIntegrationInventory(args) {
  if (args.length === 1 && help.includes(args[0]) || args.length === 2 && ['list', 'show', 'capabilities', 'enable', 'disable', 'menu', 'controls', 'choose'].includes(args[0]) && help.includes(args[1])) return { help: true };
  const [command, ...words] = args;
  const takeId = () => {
    const id = words.shift();
    if (typeof id !== 'string' || !idPattern.test(id)) commandError();
    return id;
  };
  if (!['list', 'show', 'capabilities', 'enable', 'disable', 'menu', 'controls', 'choose'].includes(command)) commandError();
  let id, visible, screen, ref, json = false, preview = false, filter;
  if (command === 'menu') {
    const verb = words.shift();
    if (!['show', 'hide'].includes(verb)) commandError();
    visible = verb === 'show';
  }
  if (command !== 'list') {
    id = takeId();
    if (!integrationId.test(id)) commandError();
  }
  if (command === 'choose') { ref = words.shift(); if (typeof ref !== 'string' || !/^reviewed:[a-f0-9-]{36}$/.test(ref)) commandError(); }
  while (words.length) {
    const flag = words.shift();
    if (flag === '--json' && !json) json = true;
    else if (command === 'list' && !filter && ['--active', '--paused'].includes(flag)) filter = flag;
    else if (['menu','controls','choose'].includes(command) && flag === '--screen' && !screen) screen = takeId();
    else if (['enable', 'disable'].includes(command) && flag === '--preview' && !preview) preview = true;
    else commandError();
  }
  if (['menu','controls','choose'].includes(command) && !screen) commandError();
  return { command, id, filter, json, screen, visible, preview, ref };
}

async function verifiedHome(root) {
  try {
    const home = await realpath(root);
    if (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration') throw Error('Select the outer workspace.');
    resolveDataRoot(home);
    return home;
  } catch { throw Error('Could not resolve the selected verified Hobkin home.'); }
}

const printJson = value => `${JSON.stringify(value)}\n`;
const controlFailures = new Set(['invalid', 'forbidden', 'unauthorized', 'unavailable', 'stale', 'cancelled', 'busy', 'unconfirmed', 'awaiting-user']);

export async function runIntegrationInventory(root, args, { observeBrowserGuidance = false } = {}) {
  const { command, id, filter, json, screen, visible, preview, ref, help: wantsHelp } = parseIntegrationInventory(args);
  if (wantsHelp) return INTEGRATION_INVENTORY_HELP;
  const home = await verifiedHome(root);
  if (command === 'controls' || command === 'choose') return runUiDrive(home, { action: { kind: 'shell', op: `integration-${command}`, id, screen, ...(command === 'choose' ? {ref} : {}) }, json });
  if (command === 'menu') return runUiDrive(home, { action: { kind: 'shell', op: 'integration-menu', id, screen, visible }, json });
  let address;
  try { address = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8')); }
  catch { throw Error('Hobkin is not running in the selected home, or its host address is invalid.'); }
  const { port, token } = address ?? {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid Hobkin host address.');
  const mutation = ['enable', 'disable'].includes(command);
  const running = command === 'enable';
  const path = mutation ? '/integrations/control' : command === 'list' ? '/integrations/list' : `/integrations/${command}/${encodeURIComponent(id)}`;
  const signal = AbortSignal.timeout(mutation && !preview ? 75000 : 8000);
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: mutation ? 'POST' : 'GET', redirect: 'manual', signal,
      headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), ...(mutation ? { 'content-type': 'application/json' } : {}) },
      ...(mutation ? { body: JSON.stringify({ v: 1, id, running, preview }) } : {}),
    });
  } catch { throw Error(mutation ? 'Integration control unconfirmed; inspect live state before further action. No retry was made.' : 'Could not reach the running Hobkin host.'); }
  if (response.status >= 300 && response.status < 400) throw Error('Integration request refused a redirect.');
  let body;
  try { body = await response.json(); } catch { throw Error(mutation ? 'Integration control unconfirmed; inspect live state. No retry was made.' : 'Invalid integration inventory receipt.'); }
  if (!response.ok) {
    if (mutation) {
      const code = body?.error?.code;
      const reason = controlFailures.has(code) ? code : 'unconfirmed';
      const note = reason === 'unavailable' ? ' Native human confirmation is unavailable or the host cannot fulfill the request.' : reason === 'cancelled' ? ' Human confirmation was declined or cancelled.' : '';
      throw Error(`Integration control ${reason}.${note} No retry was made; inspect live state.`);
    }
    if (response.status === 404) throw Error('Integration unavailable in the current catalog.');
    throw Error(`Integration inventory unavailable (HTTP ${response.status}).`);
  }
  const invalid = () => { throw Error(mutation ? 'Integration control unconfirmed: invalid receipt. No retry was made.' : 'Invalid integration inventory receipt.'); };
  const text = value => typeof value === 'string' && !!value.length && !controls.test(value) && !value.includes(token);
  const validId = value => text(value) && idPattern.test(value);
  const asIds = value => {
    if (!Array.isArray(value) || !value.every(validId) || new Set(value).size !== value.length) invalid();
    return value;
  };
  if (body?.ok !== true || body.home !== home || !text(body.home)) invalid();
  if (mutation) {
    if (body.id !== id || !validId(body.id) || typeof body.previous !== 'boolean' || body.running !== running || body.preview !== preview) invalid();
    if (preview) {
      const result = { id, previous: body.previous, requestedRunning: running, preview: true, applied: false, affectedScreens: null, affectedWorkflows: null };
      const unchanged = body.previous === running;
      let details = 'Affected screens and workflows: not observed.';
      if (Object.hasOwn(body, 'impact')) {
        const impact = body.impact;
        if (!impact || typeof impact !== 'object' || Array.isArray(impact) || Object.keys(impact).length !== 3 || !Object.hasOwn(impact, 'screens') || !Object.hasOwn(impact, 'workflows') || ![true, false, null].includes(impact.workflowFolder)) invalid();
        result.affectedScreens = impact.screens === null ? null : asIds(impact.screens);
        const workflows = impact.workflows;
        if (workflows !== null && (!Array.isArray(workflows) || !workflows.every(workflow => text(workflow) && workflow.startsWith(`${id}/`) && workflowName.test(workflow.slice(id.length + 1))) || new Set(workflows).size !== workflows.length)) invalid();
        if (unchanged && (result.affectedScreens?.length !== 0 || workflows?.length !== 0) || !unchanged && running && workflows !== null) invalid();
        result.affectedWorkflows = workflows;
        result.impact = { screenEvidence: unchanged ? 'no-change' : running ? 'declared' : 'registered', workflowEvidence: unchanged ? 'no-change' : workflows === null ? 'not-observed' : 'enabled-admitted', workflowFolderDeclared: impact.workflowFolder };
        const describe = ids => ids === null ? 'not observed' : ids.join(', ') || 'none';
        details = unchanged ? 'Already in the requested runtime state; no transition effects.' : `${running ? 'Declared screens potentially exposed' : 'Registered screens potentially stopped'}: ${describe(result.affectedScreens)}. ${running ? 'Available workflows after enabling' : 'Enabled admitted workflows potentially stopped'}: ${describe(workflows)}. Workflow folder declared: ${impact.workflowFolder === null ? 'not observed' : impact.workflowFolder ? 'yes' : 'no'}.`;
      }
      return json ? printJson(result) : `${id}: preview only; currently ${body.previous ? 'running' : 'not running'}, requested ${running ? 'running' : 'not running'}. No change applied. ${details}\n`;
    }
    const result = { id, previous: body.previous, running, observed: true };
    return json ? printJson(result) : `${id}: ${running ? 'running' : 'not running'} (observed${body.previous === running ? '; already in requested runtime state' : ''}).\n`;
  }
  if (!text(body.epoch) || body.epoch.length > 256) invalid();
  // This is the client's receipt time, not a claimed host-side sample timestamp.
  const receivedAt = new Date().toISOString();
  const live = `Live host: ${home} (owner epoch ${body.epoch}; receipt received ${receivedAt})\n`;
  const row = item => {
    if (!validId(item?.id) || !integrationId.test(item.id) || !text(item.name) || item.name.length > 256 || typeof item.running !== 'boolean' || !['running', 'paused', 'unavailable'].includes(item.state) || (item.state === 'running') !== item.running) invalid();
    const screens = asIds(item.screens);
    if (!item.running && screens.length) invalid();
    return { id: item.id, name: item.name, running: item.running, state: item.state, screens };
  };
  const summary = item => `${item.id}  ${item.name}  ${item.state}${item.screens.length ? `  [${item.screens.join(', ')}]` : ''}\n`;
  if (command === 'list') {
    if (!Array.isArray(body.integrations)) invalid();
    const rows = body.integrations.map(row);
    if (new Set(rows.map(item => item.id)).size !== rows.length) invalid();
    const listed = filter ? rows.filter(item => item.state === (filter === '--active' ? 'running' : 'paused')) : rows;
    if (observeBrowserGuidance) return { rows: listed, browserGuidance: ['native', 'default'].includes(body.browserGuidance) ? body.browserGuidance : 'unknown' };
    if (json) return printJson(listed);
    return live + (listed.length ? listed.map(summary).join('') : `No ${filter === '--active' ? 'active ' : filter === '--paused' ? 'paused ' : ''}integrations.\n`);
  }
  const item = body.integration;
  const basic = row(item);
  if (basic.id !== id || item.installed !== true || item.registered !== basic.running || typeof item.external !== 'boolean' || !Array.isArray(item.commands) || typeof item.workflows?.declared !== 'boolean') invalid();
  const declaredScreens = asIds(item.declaredScreens);
  if (!basic.screens.every(screen => declaredScreens.includes(screen))) invalid();
  const argKinds = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'enum']);
  const commands = item.commands.map(command => {
    if (!validId(command?.id) || !command.id.startsWith(`${id}.`) || !['view', 'host'].includes(command.runs) || ![true, false, null].includes(command.available) || (!basic.running && command.available !== false)) invalid();
    let args;
    if (Object.hasOwn(command, 'args')) {
      if (!Array.isArray(command.args) || command.args.length > 16) invalid();
      const seenNames = new Set();
      args = command.args.map(arg => {
        if (!arg || typeof arg !== 'object' || Array.isArray(arg) || !validId(arg.name) || seenNames.has(arg.name) || !argKinds.has(arg.kind) || typeof arg.required !== 'boolean') invalid();
        seenNames.add(arg.name);
        if (Object.hasOwn(arg, 'description') && (!text(arg.description) || arg.description.length > 256)) invalid();
        if (Object.hasOwn(arg, 'values') && (!Array.isArray(arg.values) || !arg.values.length || arg.values.length > 16 || !arg.values.every(v => text(v) && v.length <= 256) || new Set(arg.values).size !== arg.values.length)) invalid();
        return { name: arg.name, kind: arg.kind, required: arg.required, ...(Object.hasOwn(arg, 'description') ? { description: arg.description } : {}), ...(Object.hasOwn(arg, 'values') ? { values: [...arg.values] } : {}) };
      });
    }
    return { id: command.id, runs: command.runs, available: command.available, ...(args?.length ? { args } : {}) };
  });
  if (new Set(commands.map(command => command.id)).size !== commands.length) invalid();
  const available = item.workflows.available;
  if (available !== null && (!Array.isArray(available) || !available.every(workflow => text(workflow) && workflow.startsWith(`${id}/`) && workflowName.test(workflow.slice(id.length + 1))) || new Set(available).size !== available.length)) invalid();
  if (!basic.running && (available === null || available.length)) invalid();
  const workflows = { declared: item.workflows.declared, available };
  const contributions = { menu: null, status: null, home: null, search: null };
  if (!item.contributions || !Object.keys(contributions).every(key => item.contributions[key] === null)) invalid();
  // The named snapshot is observation-only; the host compares this inventory's owner epoch to
  // the current seat before dispatch and when receiving the window reply. Never open or focus a
  // surface to acquire evidence. Host-only data remains useful when the window can't attest it.
  if (command === 'capabilities' && basic.running && validId(body.epoch)) {
    try {
      const observed = JSON.parse(await runUiDrive(home, {
        action: { kind: 'shell', op: 'integration-capabilities', id, epoch: body.epoch }, json: true,
      }));
      const capability = observed.view.integrationCapabilities;
      // runUiDrive validates the closed bounded window projection, home, and requested id.
      // Check the host's declarations too; never join a contradictory window registration.
      if (observed.home === home && capability.integration === id && !JSON.stringify(capability).includes(token) && capability.screens.every(screen =>
        declaredScreens.includes(screen.id) && (screen.kind === 'reviewed') === basic.screens.includes(screen.id))) {
        if (capability.scope === 'spotlight') {
          // The sole Spotlight surface attests its own entries, never the covered menu or Home.
          contributions.search = capability.spotlight;
        } else {
          contributions.menu = capability.screens.map(({ id, pinned, rendered, kind, handoff }) => ({ id, pinned, rendered, kind, ...(handoff === 'human' ? { handoff } : {}) }));
          const statuses = capability.screens.filter(screen => Object.hasOwn(screen, 'indicator'));
          contributions.status = statuses.length ? statuses.map(({ id, indicator }) => ({ id, indicator })) : null;
          contributions.home = capability.home;
        }
      }
    } catch { /* No attested observation; not an observed empty surface. Never retry. */ }
  }
  const interactions = [];
  if (command === 'capabilities' && basic.running) {
    for (const screenId of declaredScreens) {
      interactions.push({
        surface: 'menu',
        target: screenId,
        refScope: 'exact-screen-id',
        command: `hobkin open integration ${id} --screen ${screenId}`,
        menuCommand: `hobkin integrations menu show|hide ${id} --screen ${screenId}`,
        ...(basic.screens.includes(screenId) ? { controlsCommand: `hobkin integrations controls ${id} --screen ${screenId}` } : {}),
        effect: 'navigate',
      });
    }
    if (contributions.status?.length) {
      interactions.push({
        surface: 'status',
        refScope: 'live-surface-only',
        command: 'hobkin menu open screens -> hobkin ui context-open REF -> hobkin ui context-choose REF',
        effect: 'inspect-or-stage-unsent-ask',
      });
    }
    if (contributions.home?.length) {
      interactions.push({
        surface: 'home',
        refScope: 'live-surface-only',
        command: 'hobkin home show -> hobkin home choose REF',
        effect: 'navigate',
      });
    }
    if (contributions.search?.length) {
      interactions.push({
        surface: 'spotlight',
        refScope: 'live-surface-only',
        command: 'hobkin open spotlight -> hobkin ui search TEXT -> hobkin ui read -> hobkin ui choose REF open',
        effect: 'navigate-or-focus',
      });
    }
    for (const workflowId of workflows.available ?? []) {
      interactions.push({
        surface: 'workflow',
        target: workflowId,
        refScope: 'exact-workflow-id',
        command: `hobkin workflows show|run|enable|disable ${workflowId}`,
        effect: 'human-handoff',
      });
    }
  }
  const result = { ...basic, home, ownerEpoch: body.epoch, receivedAt, installed: true, registered: item.registered, external: item.external, declaredScreens, commands, workflows, contributions, ...(command === 'capabilities' ? { interactions } : {}) };
  if (json) return printJson(result);
  const availability = value => value === null ? 'unavailable / not observed' : value ? 'available' : 'disabled';
  const formatArgs = args => args?.length ? ` (${args.map(a => `${a.name}${a.required ? '' : '?'}: ${a.kind === 'enum' && a.values ? a.values.join('|') : a.kind}`).join(', ')})` : '';
  return live + summary(result) + `Installed: yes; registered: ${result.registered ? 'yes' : 'no'}; external: ${result.external ? 'yes' : 'no'}\nDeclared screens: ${declaredScreens.join(', ') || 'none'}\nReviewed iframe screens: ${basic.screens.join(', ') || 'none observed'}\nCommands:\n${commands.map(command => `  ${command.id} (${command.runs})${formatArgs(command.args)}: ${availability(command.available)}\n`).join('') || '  none declared\n'}Workflow folder declared: ${workflows.declared ? 'yes' : 'no'}; available: ${workflows.available === null ? 'not observed' : workflows.available.join(', ') || 'none'}\nContributions (menu/status/home/search):\n${Object.entries(contributions).map(([kind, entries]) => `  ${kind}: ${entries === null ? 'not observed' : entries.length ? JSON.stringify(entries) : 'none observed (empty)'}\n`).join('')}${command === 'capabilities' && interactions.length ? `Interactions (observation ordinals are never command handles):\n${interactions.map(entry => `  ${entry.surface}${entry.target ? ` (${entry.target})` : ''}: ${entry.command} [${entry.effect}]\n`).join('')}` : ''}`;
}
