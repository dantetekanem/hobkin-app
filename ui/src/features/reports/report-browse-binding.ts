import type { BrowseReportsReceipt } from 'hobkin/src/cli/report-browse-contract.mjs'
import type { KindFilter } from './inbox.ts'
import type { Report } from './report.ts'

export type ReportListDraw = Omit<BrowseReportsReceipt, 'reader'> & {
  reports: readonly Report[]
  filtered: readonly Report[]
  chooseKind: (kind: KindFilter) => void
  chooseCategory: (category: string | null) => void
  chooseTitle: (title: string) => void
  more: () => void
  step?: (delta: 1 | -1) => void
  close?: () => void
}
const listDraws = new WeakMap<HTMLElement, ReportListDraw>()
export function commitReportList(node: HTMLElement, binding: ReportListDraw) {
  listDraws.set(node, binding)
  return () => { if (listDraws.get(node) === binding) listDraws.delete(node) }
}
export const committedReportList = (node: HTMLElement) => listDraws.get(node)

/** Native close restores the closed report's row, falling back to the first drawn row. */
export function reportCloseRow(root: HTMLElement | null, id: string) {
  const rows = Array.from(root?.querySelectorAll<HTMLElement>('[data-report-row]') ?? [])
  return rows.find(row => row.dataset.reportRow === id) ?? rows[0]
}
