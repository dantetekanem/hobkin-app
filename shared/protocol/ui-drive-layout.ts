// One closed grammar across the CLI, host, and owner window. Request-only evidence, not app state.
export {
  isUiDriveLayoutAction, isUiDriveLayoutView, isLayoutReceipt, matchesLayoutReceipt, canApplyLayout, matchesLayoutChange,
  type LayoutAction, type LayoutReceipt, type UiDriveLayoutView,
} from 'hobkin/src/cli/layout/window-contract.mjs'
