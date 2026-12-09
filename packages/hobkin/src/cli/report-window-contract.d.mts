export type ReportPart = 'full' | 'short';
export type OpenReportAction = { kind: 'open-report'; id: string } & ({ part?: ReportPart; navigation?: never } | { part?: never; navigation: 'saved-run' | 'back' | 'delete' | 'undo' });
export type ReportReceipt = { id: string; part: ReportPart | 'saved-run' | 'undone' } | { id: string; part: 'pending-delete'; until: number };
export function isReportWindowId(value: unknown): value is string;
export function isReportPart(value: unknown): value is ReportPart;
export function isUiDriveReportAction(value: unknown): value is OpenReportAction;
export function matchesReportReceipt(action: unknown, receipt: unknown): receipt is ReportReceipt;
export function isUiDriveReportView(view: unknown): view is {
  screen: 'reports'; revision: number; visible: true; focus: null; overlay: null; selection: null; overlayStack: []; report: ReportReceipt;
};
