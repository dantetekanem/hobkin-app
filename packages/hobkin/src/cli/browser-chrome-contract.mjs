import { canvasOwner } from './canvas-window-contract.mjs';

export const browserChromeControls = ['address', 'password', 'file', 'permissions', 'dismiss-choices', 'dismiss-status'];
const dismissControls = ['dismiss-choices', 'dismiss-status'];
const revision = v => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v);
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
export function isBrowserChromeAction(a) {
  if (a?.kind !== 'browser-chrome' || !canvasOwner(a.owner)) return false;
  if (a.op === 'status') return exact(a, ['kind', 'op', 'owner']);
  if (!exact(a, ['kind', 'op', 'owner', 'control', 'revision']) || !browserChromeControls.includes(a.control) || !revision(a.revision)) return false;
  return a.op === 'handoff' ? !dismissControls.includes(a.control) : a.op === 'dismiss' && dismissControls.includes(a.control);
}
function isReceipt(v) {
  return exact(v, ['owner', 'revision', 'controls', 'receipt']) && canvasOwner(v.owner) && revision(v.revision) && Array.isArray(v.controls) && v.controls.length === browserChromeControls.length && v.controls.every((row, i) => exact(row, ['id', 'state']) && row.id === browserChromeControls[i] && (row.id === 'address' ? ['focus', 'unavailable'] : row.id === 'password' ? ['human-only', 'unavailable'] : dismissControls.includes(row.id) ? ['dismiss-only', 'unavailable'] : ['unavailable']).includes(row.state)) && (v.receipt === null || exact(v.receipt, ['control','status']) && (v.receipt.control === 'address' && v.receipt.status === 'focused-for-human' || v.receipt.control === 'password' && v.receipt.status === 'human-handoff' || dismissControls.includes(v.receipt.control) && v.receipt.status === 'dismissed-local-state'));
}
export function matchesBrowserChrome(a, v) {
  if (!isBrowserChromeAction(a) || !isReceipt(v) || a.owner !== v.owner) return false;
  if (a.op === 'status') return v.receipt === null;
  if (a.revision !== v.revision || !exact(v.receipt, ['control', 'status']) || a.control !== v.receipt.control) return false;
  return a.op === 'dismiss'
    ? dismissControls.includes(a.control) && v.receipt.status === 'dismissed-local-state' && v.controls.some(row => row.id === a.control && row.state === 'dismiss-only')
    : v.controls.some(row => row.id === a.control && (row.state === 'focus' && v.receipt.status === 'focused-for-human' || row.state === 'human-only' && v.receipt.status === 'human-handoff'));
}

export function isBrowserChromeView(v) {
  return exact(v, ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'browserChrome']) && isReceipt(v.browserChrome) && v.screen === (v.browserChrome.owner === 'main' ? 'canvas' : 'agent') && Number.isSafeInteger(v.revision) && v.revision >= 0 && v.visible === true && v.focus === null && v.overlay === null && v.selection === v.browserChrome.owner;
}
export function matchesBrowserChromeView(a, v) {
  return isBrowserChromeView(v) && matchesBrowserChrome(a, v.browserChrome);
}

/** Formats only validated receipts, with no page title, URL, field value or credential material. */
export function formatBrowserChrome(a, v) {
  if (!matchesBrowserChrome(a, v)) throw Error('Native browser chrome response did not match the requested owner and control.');
  const lines = [`Native Canvas browser chrome: ${v.owner}`, `Chrome revision: ${v.revision}`];
  for (const row of v.controls) lines.push(`${row.id}: ${row.state}`);
  if (v.receipt?.status === 'focused-for-human') lines.push('Address field focused for the human. Enter the address yourself; no input or navigation was sent.');
  if (v.receipt?.status === 'human-handoff') lines.push('Use Fill with 1Password in the visible native Canvas browser bar yourself. No picker or sign-in operation was sent.');
  if (v.receipt?.status === 'dismissed-local-state') lines.push('Only the visible local 1Password chooser or status was dismissed. No login item data was read and no password operation was sent.');
  lines.push('File and permission controls are not exposed in the Canvas browser bar. Use the page’s own file control or any native permission prompt yourself, if present. Their presence has not been verified.');
  return lines.join('\n');
}
