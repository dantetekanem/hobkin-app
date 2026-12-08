// The pure grammar is packaged with the CLI, and used unchanged by host and UI.
export {
  WORK_TABS, WORK_SECTIONS, WORK_LOAD_ROWS, isWorkDestination, isUiDriveWorkAction,
  isWorkReceipt, matchesWorkReceipt, workOverlay, isUiDriveWorkView, projectWorkWindowView,
  type WorkDestination, type WorkReceipt, type OpenWorkAction, type WorkOverlay, type UiDriveWorkView,
} from 'hobkin/src/cli/work/window-contract.mjs'
