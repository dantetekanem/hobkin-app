import { isUiDriveReportView, matchesReportReceipt } from './report-window-contract.mjs';
const exact = (v, fields) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k));
export const isReminderOccurrenceId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}:\d{4}-\d{2}-\d{2}$/.test(value);
const instant = v => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const words = (v, max) => typeof v === 'string' && !!v.trim() && v.length <= max;
const terminal = v => v === 'done' || v === 'dismissed';
const row = v => exact(v,['id','title','dueAt','deliveredAt','status','resolvedAt','supportingReport']) && isReminderOccurrenceId(v.id) && words(v.title,160) && instant(v.dueAt) && instant(v.deliveredAt) && v.deliveredAt >= v.dueAt && (v.status === 'pending-confirmation' ? v.resolvedAt === null : terminal(v.status) && instant(v.resolvedAt)) && (v.supportingReport === null || v.supportingReport === v.id);
export function isReminderRequest(v) {
  return v?.op === 'list' ? exact(v,['op']) : ['done','dismiss','open'].includes(v?.op) && exact(v,['op','id']) && isReminderOccurrenceId(v.id);
}
export function matchesReminderReceipt(action, receipt, home) {
  if (!isReminderRequest(action) || receipt?.ok !== true || receipt.home !== home) return false;
  if (action.op === 'open') return exact(receipt,['ok','home','report']) && isUiDriveReportView(receipt.report) && matchesReportReceipt({kind:'open-report',id:action.id},receipt.report.report);
  if (action.op === 'list') return exact(receipt,['ok','home','rows']) && Array.isArray(receipt.rows) && receipt.rows.length <= 100 && receipt.rows.every(row) && new Set(receipt.rows.map(v=>v.id)).size === receipt.rows.length;
  return exact(receipt,['ok','home','occurrence','result','requested']) && row(receipt.occurrence) && receipt.occurrence.id === action.id && receipt.requested === action.op && terminal(receipt.occurrence.status) && (receipt.result === 'already-resolved' || receipt.result === 'resolved' && receipt.occurrence.status === (action.op === 'done' ? 'done' : 'dismissed'));
}
export const REMINDER_HELP = `  reminders list [--json] [--home directory]  list delivered occurrences and available supporting reports
  reminders done ID | dismiss ID  request native user approval for this exact occurrence
  reminders open ID  open the exact occurrence's supporting report without answering the reminder
`;
export function parseReminderCommand(args) {
  const words = [...args];
  if (words.length === 1 && ['help','--help','-h'].includes(words[0])) return {help:true};
  const op = words.shift();
  const action = {op,...(op === 'list' ? {} : {id:words.shift()})};
  if (!isReminderRequest(action)) throw Error('Invalid reminders operation or occurrence ID. Run hobkin reminders --help.');
  let json = false;
  if (words[0] === '--json') { words.shift(); json = true; }
  if (words.length) throw Error('Unexpected reminders arguments. Run hobkin reminders --help.');
  return {action,json};
}
