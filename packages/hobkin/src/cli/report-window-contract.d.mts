export type ReportPart = 'full' | 'short';
export type OpenReportAction = { kind: 'open-report'; id: string } & ({ part?: ReportPart; navigation?: never } | { part?: never; navigation: 'saved-run' | 'back' | 'delete' | 'undo' | 'saved-inspect' } | { part?: never; navigation: 'saved-focus' | 'saved-toggle'; ref: string });
export type SavedPageField = 'tool-output'|'tool-parameters'|'stored-content'|'thinking'|'fields'|'codemode-output'|'codemode-source'|'codemode-fields';
export type SavedControl = { ref:string; kind:'step'|'thinking'|'fields'|'tool-output'|'tool-parameters'|'stored-content'|'codemode'|`${SavedPageField}-more`|`${SavedPageField}-less`; entryKind:'user'|'assistant'|'tool-result'|'other'; step:number; open:boolean|null };
export type SavedInspection = {steps:number; omitted:number; controls:SavedControl[]};
export type ReportReceipt = {id:string; part:'saved-run-inspect'; inspection:SavedInspection} | {id:string; part:'saved-run-action';ref:string} | { id: string; part: ReportPart | 'saved-run' | 'undone' } | { id: string; part: 'pending-delete'; until: number };
export function isReportWindowId(value: unknown): value is string;
export function isReportPart(value: unknown): value is ReportPart;
export function isUiDriveReportAction(value: unknown): value is OpenReportAction;
export function matchesReportReceipt(action: unknown, receipt: unknown): receipt is ReportReceipt;
export function isUiDriveReportView(view: unknown): view is {
  screen: 'reports'; revision: number; visible: true; focus: null; overlay: null; selection: null; overlayStack: []; report: ReportReceipt;
};
