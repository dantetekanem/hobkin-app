export const WORK_TABS: readonly ['work', 'reviews', 'statistics'];
export const WORK_SECTIONS: readonly ['working', 'queue', 'finished', 'workload', 'allowance', 'hold', 'discovery', 'new-project'];
export const WORK_LOAD_ROWS: readonly ['agents', 'autoPick', 'changesADay', 'dailyTokens', 'hours', 'shipFirst', 'reviewOnFinish', 'reviewPulls'];
export interface WorkDestination {
  tab?: typeof WORK_TABS[number];
  project?: string | null;
  section?: typeof WORK_SECTIONS[number];
  item?: string;
  part?: 'summary' | 'details' | 'try-it' | 'action' | 'proof' | 'review' | 'pr' | 'preview' | 'all-projects' | 'response' | 'dismiss-response' | 'close';
  head?: string;
  verb?: string;
  version?: string;
  expires?: number;
  draft?: string;
  run?: string;
  follow?: true;
  return?: true;
  order?: 'easiest' | 'priority' | 'grade' | 'oldest' | 'smallest';
  days?: number;
  chart?: string;
  from?: string;
  to?: string;
}
export interface WorkReceipt extends WorkDestination { tab: NonNullable<WorkDestination['tab']>; menu?: 'menu'|'inline'; drafted?: true; destination?: string; sheet?: true; sheetFilter?: 'all'; responseTone?: 'done'|'refused'; dismissible?: boolean; dismissed?: true; closed?: true }
export type OpenWorkAction = { kind: 'open-work' } & WorkDestination;
export type WorkOverlay = 'menu' | 'detail-queue' | 'detail-workload' | 'detail-discover' | 'detail-new-project' | 'detail-decided' | 'detail-try-it';
export interface UiDriveWorkView {
  screen: 'work' | 'reviews' | 'project' | 'proof';
  visible: true;
  revision: number;
  focus: null;
  overlay: WorkOverlay | null;
  selection: string | null;
  selectedEntity?: {kind:'project'|'proof';id:string};
  overlayStack: WorkOverlay[];
  work: WorkReceipt;
}
export function isWorkDestination(value: unknown): value is WorkDestination;
export function isUiDriveWorkAction(value: unknown): value is OpenWorkAction;
export function isWorkReceipt(value: unknown): value is WorkReceipt;
export function matchesWorkReceipt(action: unknown, receipt: unknown): receipt is WorkReceipt;
export function workOverlay(section: WorkDestination['section'], receipt?: WorkReceipt): WorkOverlay | null;
export function isUiDriveWorkView(view: unknown): view is UiDriveWorkView;
export function projectWorkWindowView(action: unknown, view: unknown, token?: string): UiDriveWorkView;
export function parseOpenWorkArgs(args: readonly string[]): {action: OpenWorkAction | {kind:'open'; screen:'work'}; json:boolean};
