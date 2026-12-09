// Only the native Markdown paragraph renderer enrolls these nodes; a marker is not a grant.
export const reportTextBlocks = new WeakMap<HTMLElement, object>()
