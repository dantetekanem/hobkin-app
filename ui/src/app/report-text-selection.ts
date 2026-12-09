import { committedReportPage } from '@/features/reports/report-drive-binding.ts'
import { publishedReport, useReports } from '@/features/reports/store.ts'
import { shortOf } from '@/features/reports/report.ts'
import { useQuotes } from '@/features/selection/quotes.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { hasAgentDrafts } from '@/features/work/use-agent-draft.ts'
import { memoryStore } from '@/features/memory/use-memories.ts'
import { useView } from './view-store.ts'
import type { Control, ShellLanding, UiDriveObservation } from './ui-drive.ts'

import { reportTextBlocks } from '@/features/reports/text-selection-binding.ts'
const BLOCK = 'p[data-report-text-block]'

export function mountedReportText(page: Document, usable: (node: HTMLElement) => boolean) {
  let number = 0
  type Target = { owner: HTMLElement; root: HTMLElement; reader: HTMLElement; readerPage: HTMLElement; article: HTMLElement; binding: object; part: HTMLElement; revision: number; publication: string; short: string | undefined; shortCurrent: boolean; enrollment: object; text: Text; words: string; host: object | null; home: string; epoch: number }
  const refs = new WeakMap<HTMLElement, { target: Target; key: string }>()
  const same = (a: Target, b: Target) => Object.keys(a).every(key => a[key as keyof Target] === b[key as keyof Target])
  const unique = (root: ParentNode, selector: string) => {
    const nodes = root.querySelectorAll<HTMLElement>(selector)
    return nodes.length === 1 ? nodes[0] : undefined
  }
  function clean() {
    const { draft, outbox } = useChat.getState(), memory = memoryStore.getState()
    return !(draft.text || draft.attachments.length || draft.kept.length || draft.place === 'editor' || draft.leaving || outbox.entries.length || hasAgentDrafts() || Object.keys(useQuotes.getState().byTarget).length || Object.keys(memory.drafts).length || memory.nowEdit || Object.keys(memory.busy).length || memory.nowBusy || page.activeElement?.closest('input, textarea, select, iframe, [contenteditable]:not([contenteditable="false"])'))
  }
  function context(obs: UiDriveObservation) {
    const state = useReports.getState(), host = hostStore.getState(), id = state.openId
    if (!obs.visible || obs.screen !== 'reports' || obs.routeKey !== 'reports' || useView.getState().screen !== 'reports' || !obs.owner || obs.overlay || obs.overlayStack?.length || obs.surface || obs.focus === 'web-page' || !id || obs.selection !== `reports:${id}` || state.inbox.removed || !isLive(host) || !host.home || !host.snapshotReady || host.snapshot.connection !== 'connected') return
    const owner = obs.owner as HTMLElement, report = publishedReport(id)
    if (!report || !owner.isConnected || owner.ownerDocument !== page) return
    const root = unique(owner, '[data-report-drive-root]')
    const reader = root && unique(root, '[data-reader]')
    const readerPage = reader && unique(reader, '[data-reader-page]')
    const article = readerPage && unique(readerPage, '[data-report-drive-page]')
    const binding = article && committedReportPage(article)
    if (!root || !readerPage || !article || !binding || binding.report !== report || !reader || reader.getAttribute('data-reader') !== id || readerPage?.getAttribute('data-reader-page') !== id || root?.querySelector('[data-saved-run]')) return
    return {owner, root, reader, readerPage, article, binding, revision: state.selectionRevision, publication: report.body, short: report.short, host: host.owner, home: host.home, epoch: host.epoch, shortCurrent: binding.short === shortOf(report)}
  }
  function targets(obs: UiDriveObservation) {
    const current = context(obs)
    if (!current) return []
    const offered: {node: HTMLElement; target: Target; range: Range; key: string; label: string}[] = []
    for (const node of current.article.querySelectorAll<HTMLElement>(BLOCK)) {
      const enrollment = reportTextBlocks.get(node), part = node.closest<HTMLElement>('[data-report-drive-part]')
      // Deliberately plain paragraphs only, not inline markup, links, controls, folds or arbitrary descendant text.
      const child = node.firstChild
      if (!enrollment || !part || !['full', 'short'].includes(part.getAttribute('data-report-drive-part') ?? '') || !current.article.contains(part) || part.getAttribute('data-report-drive-part') === 'short' && !current.shortCurrent || !node.isConnected || !usable(node) || node.closest('details, a, button, [contenteditable], [hidden], [inert], [aria-hidden="true"]') || node.childNodes.length !== 1 || child?.nodeType !== 3 || !child.nodeValue?.trim()) continue
      const win = page.defaultView
      if (!win || win.getComputedStyle(node).userSelect === 'none') continue
      const text = child as Text, words = text.data
      const range = page.createRange()
      range.setStart(text, 0)
      range.setEnd(text, words.length)
      const rects = [...range.getClientRects()]
      // Require every line's corners and center to belong to this paragraph and fit the visible window.
      if (!rects.length || rects.some(rect => rect.left < 0 || rect.top < 0 || rect.right > win.innerWidth || rect.bottom > win.innerHeight || rect.width <= 0 || rect.height <= 0 || [rect.left + 0.5, (rect.left + rect.right) / 2, rect.right - 0.5].some(x => [rect.top + 0.5, (rect.top + rect.bottom) / 2, rect.bottom - 0.5].some(y => !node.contains(page.elementFromPoint(x, y)))))) continue
      const target = {...current, part, enrollment, text, words}
      let ref = refs.get(node)
      if (!ref || !same(ref.target, target)) {
        ref = {target, key: `report-text:${++number}`}
        refs.set(node, ref)
      }
      offered.push({node, target, range, key: ref.key, label: `Select ${part.getAttribute('data-report-drive-part')} report paragraph ${offered.length + 1}`})
    }
    return offered
  }
  function controls(obs: UiDriveObservation): Control[] {
    if (obs.screen !== 'reports' || !obs.visible || !obs.owner || obs.overlay || obs.overlayStack?.length || obs.surface) return []
    const selection = page.getSelection?.()
    if (!selection || !selection.isCollapsed || !clean()) return []
    return targets(obs).map(({node, key, label}) => ({key, owner:node, role:'text-block', label, disabled:false, gestures:['choose']}))
  }
  function select(obs: UiDriveObservation, control: Control, mayAct: () => boolean): ShellLanding | undefined {
    const selection = page.getSelection?.()
    if (!selection || !selection.isCollapsed || !clean()) return
    const chosen = targets(obs).find(item => item.node === control.owner && item.key === control.key)
    if (!chosen || !mayAct() || !clean() || !selection.isCollapsed) return
    selection.removeAllRanges()
    selection.addRange(chosen.range)
    return after => {
      if (!mayAct() || !clean() || after.owner !== obs.owner || page.getSelection() !== selection || selection.rangeCount !== 1 || selection.isCollapsed) return false
      const live = targets(after).find(item => item.node === chosen.node && item.key === chosen.key)
      if (!live) return false
      const actual = selection.getRangeAt(0)
      return actual.startContainer === live.target.text && actual.endContainer === live.target.text && actual.startOffset === 0 && actual.endOffset === live.target.words.length
    }
  }
  return { controls, select }
}
