import { Columns2, Rows2, UnfoldVertical, X } from 'lucide-react'
import { animate, motion, useMotionValueEvent, useTransform } from 'motion/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Unit } from '#shared/review/assessment.ts'
import { hashLines } from '#shared/review/lines.ts'
import type { ReviewFileContents, ReviewNode } from '#shared/review/types.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { spring } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { useTimings } from '../dev/dev.ts'
import { KIND } from '../graph/kinds.tsx'
import type { AskCommand } from '../panel/ask.ts'
import { briefSource } from '../panel/brief.ts'
import { currentRule } from '../panel/defense.ts'
import { useAskHobkin } from '../panel/use-ask.ts'
import { toStepUnit, unitInFocus } from '../reading/model.ts'
import { reviewMemory, useReduced, useReviewMemory, useRig, useSession, useSessionStore, useSource } from '../state/context.tsx'
import { clampShare, codeShare, PANEL_SHARE } from '../state/look.ts'
import { useReviewSlide } from '../useReviewSlide.ts'
import { anchorIdentity, codePosition } from './code-motion.ts'
import { DiffView, type DiffViewHandle, type LineLink, type LineMark } from './DiffView.tsx'
import type { Emphasis } from './diff-rows.ts'
import { Explanation, type ExplainedUnit } from './Explanation.tsx'
import { connectedLines } from './links.ts'
import { matchesTest, ruleEvidence, testEvidence } from './test-evidence.ts'

export { clampShare, PANEL_SHARE }

/** Narrower than this, the explanation and the code are two tabs instead of two columns. */
const SPLIT_WIDTH = 760

/** The open panel's own keys. The review's key handler asks here when a key is not one of the story's. */
let openPanelKey: ((key: string, shift: boolean) => boolean) | null = null

export function panelKey(key: string, shift = false): boolean {
  return openPanelKey?.(key, shift) ?? false
}

interface Tab {
  node: ReviewNode
  fileId: string
  label: string
}

/** One tab for each file each focus node points into. A step of three tests in one file has three tabs. */
function tabsOf(nodes: readonly ReviewNode[], files: readonly { id: string; path: string }[]): Tab[] {
  const tabs: Tab[] = []
  for (const node of nodes) {
    const fileIds = [...new Set(node.anchors.map((anchor) => anchor.fileId))]
    // A node with no lines, such as a binary file, still names its file.
    if (fileIds.length === 0) fileIds.push(files.find((file) => file.path === node.subtitle)?.id ?? '')
    for (const fileId of fileIds.filter(Boolean)) {
      const fileName = (files.find((file) => file.id === fileId)?.path ?? fileId).split('/').at(-1)!
      tabs.push({ node, fileId, label: nodes.length > 1 ? node.title : fileName })
    }
  }
  return tabs
}

/** The block `by` places from the one shown, round the ends: none when there is only one. */
export function tabBeside<T>(tabs: readonly T[], active: T | undefined, by: 1 | -1): T | undefined {
  if (tabs.length < 2) return undefined
  const at = active === undefined ? -1 : tabs.indexOf(active)
  return tabs[(at + by + tabs.length) % tabs.length]
}

/**
 * The code panel. It belongs to the canvas: it rises from the canvas's bottom edge and never covers the
 * conversation. The graph moves up and re-frames in the same movement, so the node stays in view above its code.
 * On its left the change review explains the unit of that code, with quick links to ask hobkin about it, and on its
 * right is the code. When the panel is narrow the two are tabs: Explanation and Code.
 *
 * Purpose of the motion: spatial consistency. The panel comes from the bottom and leaves through the bottom,
 * on spring.sheet, so Enter then Escape pressed quickly turns it round from where it is.
 */
export function CodePanel({ height, windowHeight, units, ask }: {
  height: number
  windowHeight: number
  /** The change review's units, when it has rated this change. */
  units?: readonly Unit[]
  /** Sends to hobkin, for a live review. */
  ask: AskCommand | null
}) {
  const store = useSessionStore()
  const source = useSource()
  const rig = useRig()
  const reduced = useReduced()
  const review = useSession((session) => session.review)
  const focus = useSession((session) => session.focus)
  const code = useSession((session) => session.code)
  const codeAt = useSession((session) => session.codeAt)
  const groups = useSession((session) => session.view.groups)
  const nodeOf = useSession((session) => session.nodeOf)
  const edges = useSession((session) => session.view.edges)
  const split = useReviewMemory((memory) => memory.splitDiff)
  const picked = useSession((session) => session.selection)
  const lineCounts = useSession((session) => session.counts.lines)
  const pointed = useSession((session) => session.pointed)
  const step = useSession((session) => session.story.step)
  const stepUnit = useSession((session) => session.view.story[session.story.step]?.unit)
  const diffView = useRef<DiffViewHandle>(null)
  const surface = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLElement>(null)
  const alongside = useSession(briefSource) === 'alongside'
  const [small, setNarrow] = useState(false)
  const narrow = small && !alongside
  const [tab, setTab] = useState<'explain' | 'code'>('explain')
  const [dragging, setDragging] = useState(false)
  // The panel keeps what it showed while it slides away.
  const [lastCode, setLastCode] = useState(code)
  const [onScreen, setOnScreen] = useState(false)
  if (code != null && code !== lastCode) setLastCode(code)
  const shownCode = code ?? lastCode
  const open = code != null

  const tabs = useMemo(() => {
    const focused = focus.map((id) => nodeOf.get(id)).filter((node): node is ReviewNode => node != null)
    const shown = shownCode ? nodeOf.get(shownCode) : undefined
    return tabsOf(shown && !focused.includes(shown) ? [shown] : focused, review.files)
  }, [focus, nodeOf, review.files, shownCode])
  const [fileOf, setFileOf] = useState<Record<string, string>>({})
  const active =
    tabs.find((tab) => tab.node.id === shownCode && (picked?.fileId ?? fileOf[tab.node.id] ?? tab.fileId) === tab.fileId) ??
    tabs.find((tab) => tab.node.id === shownCode) ?? tabs[0]

  const path = review.files.find((entry) => entry.id === active?.fileId)
  const evidence = useMemo(() => active && path && !groups[active.node.id] ? testEvidence(active.node, path, review.observations) : null, [active, groups, path, review.observations])
  const earlier = useSession(session => session.codeFact ?? session.walk.lesson?.earlier?.fact)
  const rule = useMemo(() => {
    if (!active || !path) return null
    const fact = earlier?.node === active.node.id ? earlier : review.story.length === 1 ? currentRule(review, active.node) : undefined
    return fact ? ruleEvidence(active.node, path, fact) : null
  }, [active, path, earlier, review])
  const citation = evidence ?? rule
  // A test can be opened from an unrelated step. Only the test itself can explain its result.
  const unit = useMemo<ExplainedUnit | undefined>(() => {
    if (active?.node.kind === 'test') return undefined
    const focused = focus.map((id) => nodeOf.get(id)).filter((node): node is ReviewNode => node != null)
    const found = unitInFocus(units, active ? [active.node] : [], null) ?? units?.find((entry) => entry.id === stepUnit) ?? unitInFocus(units, focused, pointed)
    return found ? { ...toStepUnit(found), what: found.what, where: found.where } : undefined
  }, [active, focus, nodeOf, pointed, stepUnit, units])
  const askAbout = useAskHobkin(ask, active?.node.id)

  // Two columns when there is room for both, two tabs when there is not. Only a change of side draws again.
  useLayoutEffect(() => {
    const element = sheet.current
    if (!element) return
    const measure = () => setNarrow(element.offsetWidth < SPLIT_WIDTH)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // The panel's height on screen drives the uncovered area, so the camera and the panel move as one.
  const opened = useRef(0)
  useEffect(() => {
    if (height > 0 && rig.panel.get() < 1) opened.current = performance.now()
    // While the reviewer drags its edge the panel is under their hand, so it follows without a spring.
    if (reduced || dragging) {
      rig.panel.jump(height)
      return
    }
    const playing = animate(rig.panel, height, spring.sheet)
    void playing.finished.then(() => {
      if (opened.current && height > 0) useTimings.getState().record('Panel opened', performance.now() - opened.current)
      opened.current = 0
    })
    return () => playing.stop()
  }, [dragging, height, reduced, rig])
  useMotionValueEvent(rig.panel, 'change', (value) => {
    const visible = value > 0.5
    if (visible !== onScreen) setOnScreen(visible)
  })

  const drawnHeight = height || Math.round(codeShare(reviewMemory.getState().panelShare, active?.node) * windowHeight)
  const transform = useTransform(() => `translateY(${Math.max(0, drawnHeight - rig.panel.get())}px)`)
  // The steps panel is full height on the left, so the code starts where it ends, and follows it as it tucks away. The
  // proof beside the graph is full height on the right, so the code ends where it starts.
  const left = useTransform(() => rig.side.get())
  const right = useTransform(() => rig.proof.get())

  // The file's two sides come from the source. The review file itself holds no code.
  const [files, setFiles] = useState<Record<string, ReviewFileContents | { failed: string }>>({})
  const fileId = active?.fileId
  const fileKey = JSON.stringify([review.id, review.change.item, review.change.head, review.snapshot, fileId])
  useEffect(() => {
    if (!fileId || files[fileKey]) return
    let current = true
    source.getFile(review.id, fileId).then(
      (file) => current && setFiles((before) => ({ ...before, [fileKey]: file })),
      (error: unknown) => current && setFiles((before) => ({ ...before, [fileKey]: { failed: error instanceof Error ? error.message : 'The file did not load.' } })),
    )
    return () => {
      current = false
    }
  }, [fileId, fileKey, files, review.id, source])
  const read = files[fileKey]
  const file = useMemo(() => citation && read && !('failed' in read) && !matchesTest(read, citation)
    ? { failed: evidence ? 'The source no longer matches this test.' : 'The source no longer matches the cited rule.' } : read, [read, citation, evidence])

  const emphasis = useMemo<Emphasis[]>(
    () => (active ? active.node.anchors.filter((anchor) => anchor.fileId === active.fileId).map(({ side, startLine, endLine }) => ({ side, startLine, endLine })) : []),
    [active],
  )

  const showingDiff = alongside || !narrow || tab === 'code'
  const targetKey = useMemo(() => anchorIdentity(emphasis, citation?.tag), [emphasis, citation?.tag])
  const sourceIdentity = showingDiff ? (fileId ? JSON.stringify([fileId, targetKey]) : null) : `explain:${shownCode}`
  const firstLine = citation?.tag.line ?? emphasis[0]?.startLine ?? 0
  const tabIndex = active ? tabs.indexOf(active) : -1
  const position = step + codePosition(tabIndex, showingDiff ? firstLine + 1 : 0) / (tabs.length + 1)
  useReviewSlide(surface, sourceIdentity, position, reduced || !open || !onScreen)

  // Lines selected for a note, and the lines of this file that already carry notes.
  const selection = useMemo<Emphasis | null>(() => (picked && picked.fileId === fileId ? { side: picked.side, startLine: picked.startLine, endLine: picked.endLine } : null), [fileId, picked])
  // On narrow panels the first view of a case must include its source, not just the explanation tab.
  useLayoutEffect(() => {
    if (open && citation) setTab('code')
  }, [open, codeAt, citation])
  // An external line selection may be in a different file or below the opening scroll position. Keep it visible.
  useEffect(() => {
    if (selection && open && narrow) setTab('code')
  }, [selection, open, narrow])
  useLayoutEffect(() => {
    if (!selection || !open || !file || 'failed' in file || !showingDiff) return
    diffView.current?.keepInView({ side: selection.side, line: selection.startLine })
  }, [selection, open, showingDiff, file, split])
  const marks = useMemo<LineMark[]>(() => lineCounts.filter((range) => range.fileId === fileId).map(({ side, startLine, endLine, count }) => ({ side, startLine, endLine, count })), [fileId, lineCounts])
  // The lines where the part shown reaches a part it is wired to.
  const links = useMemo<LineLink[]>(() => (active && file && !('failed' in file) ? connectedLines(active.node, active.fileId, file.head, edges, nodeOf) : []), [active, edges, file, nodeOf])
  const onSelect = useMemo(
    () => (range: Emphasis | null) => {
      if (!range || !file || 'failed' in file) {
        store.getState().selectLines(null)
        return
      }
      const text = (range.side === 'added' ? file.head : file.base) ?? ''
      store.getState().selectLines({ kind: 'lines', fileId: file.fileId, ...range, hash: hashLines(text, range.startLine, range.endLine) })
    },
    [file, store],
  )

  const select = (tab: Tab) => {
    setFileOf((before) => ({ ...before, [tab.node.id]: tab.fileId }))
    const session = store.getState()
    if (session.selection && session.selection.fileId !== tab.fileId) session.selectLines(null)
    session.showCode(tab.node.id)
  }
  const resize = (share: number) => reviewMemory.getState().setPanelShare(clampShare(share))

  useEffect(() => {
    if (!open) return
    openPanelKey = (key, shift) => {
      // Shift with Up and Down picks lines for a note, a line at a time.
      if (shift && (key === 'ArrowUp' || key === 'ArrowDown')) {
        diffView.current?.moveSelection(key === 'ArrowDown' ? 1 : -1)
        return true
      }
      // Shift with Left and Right goes to the block of code after or before, and past a file's last block into the next
      // file the panel shows, or back into the one before. With one file they go round its blocks. With one block in all
      // there is nowhere to go, and nothing moves: the keys are the panel's alone.
      if (shift && (key === 'ArrowLeft' || key === 'ArrowRight')) {
        const by = key === 'ArrowRight' ? 1 : -1
        if (narrow && tab !== 'code') {
          setTab('code')
          return true
        }
        const view = diffView.current
        if (view?.toBlock(by)) return true
        const next = tabBeside(tabs, active, by)
        if (next) select(next)
        else if (view && view.blocks() > 1) view.toEdgeBlock(by === 1 ? 'first' : 'last')
        return true
      }
      const share = codeShare(reviewMemory.getState().panelShare, active?.node)
      switch (key.toLowerCase()) {
        // V for the view in one column or two. S is the steps panel's.
        case 'v':
          reviewMemory.getState().setSplitDiff(!reviewMemory.getState().splitDiff)
          return true
        case 'e':
          diffView.current?.showMore()
          return true
        case 'f':
          diffView.current?.showWholeFile()
          return true
        case ']':
        case '[': {
          const next = tabBeside(tabs, active, key === ']' ? 1 : -1)
          if (next) select(next)
          return true
        }
        case '=':
        case '+':
          resize(share + PANEL_SHARE.step)
          return true
        case '-':
          resize(share - PANEL_SHARE.step)
          return true
        case 'pagedown':
          diffView.current?.scrollBy(12)
          return true
        case 'pageup':
          diffView.current?.scrollBy(-12)
          return true
        default:
          return false
      }
    }
    return () => {
      openPanelKey = null
    }
  })

  const recordFirstLines = useMemo(() => (ms: number) => useTimings.getState().record('First lines', ms), [])
  const { icon: Icon } = active ? KIND[active.node.kind] : KIND.code

  const explanation = (
    <div ref={showingDiff ? undefined : surface} key={shownCode} className="rv-explain rv-scroll h-full min-h-0 overflow-y-auto px-4 py-3.5" data-rv-code tabIndex={-1}>
      <Explanation unit={unit} node={active?.node} evidence={evidence} previous={rule} ask={askAbout} />
    </div>
  )
  const diff = (
    <div key="diff" className="h-full min-h-0 min-w-0 overflow-clip">
      <div ref={surface} className="h-full min-h-0">
        {!file ? (
          <p className="dv-note px-4 py-5 font-sans text-[14px] opacity-75">{fileId ? 'Reading the file…' : 'This node points at no file.'}</p>
        ) : 'failed' in file ? (
          <p className="dv-note px-4 py-5 font-sans text-[14px] opacity-70">{file.failed}</p>
        ) : (
          <DiffView key={fileKey} ref={diffView} file={file} emphasis={emphasis} lineTag={citation?.tag} reopenAt={citation ? codeAt : undefined}
            split={split} selection={selection} onSelect={onSelect} marks={marks} links={links} onFirstLines={recordFirstLines} reducedReviewMotion={reduced || !open} />
        )}
      </div>
    </div>
  )

  return (
    <motion.section
      ref={sheet}
      // A region of the review, not a dialog: Escape belongs to the graph's layer handler.
      aria-label="Code"
      aria-hidden={!open}
      inert={!open}
      data-rv-panel
      data-open={open}
      className="rv-panel absolute bottom-0 z-20 flex flex-col bg-code-bg text-code-text"
      style={{ left, right, height: drawnHeight, transform, visibility: open || onScreen ? 'visible' : 'hidden' }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the code panel"
        aria-valuemin={PANEL_SHARE.min * 100}
        aria-valuemax={PANEL_SHARE.max * 100}
        aria-valuenow={Math.round((drawnHeight / windowHeight) * 100)}
        className="group absolute inset-x-0 -top-1.5 z-10 flex h-3 cursor-row-resize touch-none justify-center"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          setDragging(true)
        }}
        onPointerMove={(event) => {
          if (dragging) resize((windowHeight - event.clientY) / windowHeight)
        }}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onDoubleClick={() => resize(codeShare(null, active?.node))}
      >
        <span className="mt-[9px] h-1 w-10 rounded-full bg-[color-mix(in_oklab,var(--hb-code-text)_26%,transparent)] transition-[background-color,transform] duration-[160ms] ease-[var(--ease-out)] group-hover:scale-x-125 group-hover:bg-[color-mix(in_oklab,var(--hb-code-text)_50%,transparent)] group-active:scale-x-125" />
      </div>

      <header className="flex h-11 shrink-0 items-center gap-2 pr-2 pl-4">
        {narrow ? (
          <div role="tablist" aria-label="Explanation or code" className="flex shrink-0 items-center gap-0.5 rounded-full bg-[color-mix(in_oklab,var(--hb-code-text)_8%,transparent)] p-0.5">
            {(['explain', 'code'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                onClick={() => setTab(value)}
                className={cn(
                  'rounded-full px-2.5 py-1 font-heading text-[12.5px] font-semibold transition-[background-color,opacity] duration-[160ms]',
                  tab === value ? 'bg-[color-mix(in_oklab,var(--hb-code-text)_16%,transparent)]' : 'opacity-75 hover:opacity-100',
                )}
              >
                {value === 'explain' ? 'Explanation' : 'Code'}
              </button>
            ))}
          </div>
        ) : null}
        <Icon className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
        {tabs.length > 1 ? (
          <div role="tablist" aria-label="Code of this step" className="flex min-w-0 items-center gap-1">
            {tabs.map((tab) => (
              <button
                key={`${tab.node.id}:${tab.fileId}`}
                type="button"
                role="tab"
                aria-selected={tab === active}
                title={tab.node.title}
                onClick={() => select(tab)}
                className={cn(
                  'max-w-[22ch] truncate rounded-full px-2.5 py-1 font-heading text-[12.5px] font-medium transition-[background-color,opacity] duration-[160ms]',
                  tab === active ? 'bg-[color-mix(in_oklab,var(--hb-code-text)_14%,transparent)]' : 'opacity-75 hover:opacity-100',
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        ) : (
          <span className="max-w-[40%] truncate font-heading text-[13px] font-semibold" title={active?.node.title}>
            {active?.node.title}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] opacity-70" title={citation?.location ?? path?.path}>
          {citation?.location ?? (path?.oldPath && path.oldPath !== path.path ? `${path.oldPath} → ${path.path}` : path?.path)}
        </span>
        {active?.node.stats && active.node.kind !== 'criterion' && active.node.kind !== 'context' ? (
          <span className="shrink-0 font-mono text-[12.5px]">
            <span className="text-ok-fg">+{active.node.stats.additions}</span> <span className="text-bad-fg">−{active.node.stats.deletions}</span>
          </span>
        ) : null}
        <PanelButton label={split ? 'One column' : 'Two columns'} keys="V" onClick={() => reviewMemory.getState().setSplitDiff(!split)}>
          {split ? <Rows2 /> : <Columns2 />}
        </PanelButton>
        <PanelButton label="Whole file" keys="F" onClick={() => diffView.current?.showWholeFile()}>
          <UnfoldVertical />
        </PanelButton>
        <PanelButton label="Close the code" keys="esc" onClick={() => store.getState().closeCode()}>
          <X />
        </PanelButton>
      </header>

      <div className={cn('grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)]', alongside || narrow ? 'grid-cols-1' : 'grid-cols-[minmax(300px,36%)_minmax(0,1fr)]')}>
        {!alongside && (!narrow || !showingDiff) ? explanation : null}
        {showingDiff ? diff : null}
      </div>
    </motion.section>
  )
}

function PanelButton({ label, keys, onClick, children }: { label: string; keys: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            onClick={onClick}
            className="grid size-8 shrink-0 place-items-center rounded-full transition-[background-color,transform] duration-[160ms] ease-[var(--ease-out)] hover:bg-[color-mix(in_oklab,var(--hb-code-text)_12%,transparent)] active:scale-[0.94] [&_svg]:size-4"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent sideOffset={6}>
        {label} <Kbd>{keys}</Kbd>
      </TooltipContent>
    </Tooltip>
  )
}
