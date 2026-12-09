export const WORK_TABS: readonly ['work', 'reviews', 'statistics'];
export const WORK_SECTIONS: readonly ['working', 'queue', 'finished', 'workload', 'allowance', 'hold', 'discovery', 'new-project'];
export const WORK_LOAD_ROWS: readonly ['agents', 'autoPick', 'changesADay', 'dailyTokens', 'hours', 'shipFirst', 'reviewOnFinish', 'reviewPulls'];
export interface WorkDestination {
  tab?: typeof WORK_TABS[number];
  project?: string | null;
  section?: typeof WORK_SECTIONS[number];
  item?: string;
}
export interface WorkReceipt extends WorkDestination { tab: NonNullable<WorkDestination['tab']> }
export type OpenWorkAction = { kind: 'open-work' } & WorkDestination;
export type WorkOverlay = 'detail-queue' | 'detail-workload' | 'detail-discover' | 'detail-new-project';
export interface UiDriveWorkView {
  screen: 'work';
  visible: true;
  revision: number;
  focus: null;
  overlay: WorkOverlay | null;
  selection: null;
  overlayStack: WorkOverlay[];
  work: WorkReceipt;
}
export function isWorkDestination(value: unknown): value is WorkDestination;
export function isUiDriveWorkAction(value: unknown): value is OpenWorkAction;
export function isWorkReceipt(value: unknown): value is WorkReceipt;
export function matchesWorkReceipt(action: unknown, receipt: unknown): receipt is WorkReceipt;
export function workOverlay(section: WorkDestination['section']): WorkOverlay | null;
export function isUiDriveWorkView(view: unknown): view is UiDriveWorkView;
export function projectWorkWindowView(action: unknown, view: unknown, token?: string): UiDriveWorkView;
export function parseOpenWorkArgs(args: readonly string[]): {action: OpenWorkAction | {kind:'open'; screen:'work'}; json:boolean};
