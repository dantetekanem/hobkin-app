import { AnimatePresence, motion, type Transition } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { HistoryEntry } from '#shared/commands/registry.ts'
import { hobkinOfAgent } from '#shared/protocol/hobkins.ts'
import { historyBadge, matchesHistory } from '@/features/chat/history-search.ts'
import { HistoryView, type HistoryViewProps } from '@/features/chat/HistoryView.tsx'
import { clockTime, dayLabel } from '@/features/reports/time.ts'
import { spring } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { hostStore, runCommand, useHasHost, useHost, useSessions } from '@/lib/host/index.ts'
import { historySelections } from './history-window.ts'
import { requestCanvasFocus } from './focus.ts'
import { keyboardHomeFor } from './key-map.ts'
import { sampleMessages } from './sample.ts'
import { stillVariants, useStill } from './still.ts'
import { useView } from './view-store.ts'

/** How far the blur goes, and how much of the chat's own color lies over it. */
const BLUR = 'blur(14px)'
const TINT = 0.72
/** How often History lists again while it still waits for titles, in milliseconds. */
const TITLING_EVERY = 3000

const badgeColors = {
  main: 'bg-ok/15 text-ok-fg',
  agent: 'bg-code/15 text-code-fg',
  claude: 'bg-warn/15 text-warn-fg',
  antigravity: 'bg-[var(--hb-gemini)]/15 text-[var(--hb-gemini)]',
} satisfies Record<HistoryEntry['source'], string>

// One transition drives the blur, the tint and the list, so the veil thickens exactly as the list slides in.
// Opacity on a parent would not do: a blurred backdrop does not fade with its parent, it pops.
const arrive: Transition = spring.sheet
const leave: Transition = { ...spring.sheet, duration: 0.3 }

/**
 * Earlier conversations, as a veil over the chat. It is not a pane: it lies inside the chat's own bounds, the
 * conversation stays visible beneath it, and it leaves as soon as something is chosen. Projects live in Work.
 *
 * Its keys are the frame's (`key-map.ts`): Up and Down walk the list, Enter chooses and Escape closes, wherever
 * the keyboard was when the veil opened. The reached row is state, not focus, so a click on the header's button
 * works the same as its key.
 */
export function ChatVeil() {
  const still = useStill()
  const veil = useView((view) => view.veil)
  const closeVeil = useView((view) => view.closeVeil)

  const close = () => {
    closeVeil()
    // Back on an agent's screen, the keyboard stays on it: the chat's input would close it.
    if (keyboardHomeFor(useView.getState().screen) === 'canvas') requestCanvasFocus()
    else document.querySelector<HTMLTextAreaElement>('[data-chat-side] textarea')?.focus()
  }

  return (
    <AnimatePresence>
      {veil !== null ? (
        <motion.div
          key="veil"
          role="dialog"
          aria-label="Earlier conversations"
          data-chat-veil
          data-ui-drive-overlay="veil"
          className="select-none-chrome absolute inset-0 z-10"
          initial="away"
          animate="here"
          exit="away"
          variants={{ away: { transition: leave }, here: { transition: arrive } }}
        >
          {/* The blur grows from nothing. */}
          <motion.div
            className="absolute inset-0"
            variants={{
              away: { backdropFilter: 'blur(0px)', transition: leave },
              here: { backdropFilter: BLUR, transition: arrive },
            }}
          />
          {/* The chat's own color settles over it. A click on the veil closes the list. */}
          <motion.div
            className="absolute inset-0 bg-background"
            variants={{ away: { opacity: 0, transition: leave }, here: { opacity: TINT, transition: arrive } }}
            onClick={close}
          />
          <motion.div
            className="relative flex max-h-full flex-col overflow-hidden"
            variants={stillVariants(
              {
                away: { opacity: 0, transform: 'translateY(-32px)', transition: leave },
                here: { opacity: 1, transform: 'translateY(0px)', transition: arrive },
              },
              still,
            )}
          >
            <Conversations onClose={close} />
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

/** A row of the list. `when` says "Now" for the conversation hobkin is in, which holds what `/clear` hid. */
interface Listed {
  source?: HistoryEntry['source']
  id: string
  title: string
  when: string
  messages: number
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))
/** A host started before History existed refuses its commands by name. Say what to do instead of the refusal. */
const listingRefusal = (error: unknown) =>
  /no command named "?history\./i.test(reason(error)) ? 'History needs hobkin to restart once: the running host is older than History.' : reason(error)

/** With no host, a row opens the chat's own sample conversation. */
const SAMPLE: HistoryViewProps['conversation'] = {
  messages: sampleMessages.flatMap(({ role, text }) => (role === 'notice' ? [] : [{ role: role === 'user' ? ('user' as const) : ('assistant' as const), text, at: null }])),
  earlier: 0,
  cut: false,
}

/**
 * Main conversations open as transcripts. Agent and Claude Code conversations open on their own page for input.
 */
function Conversations({ onClose }: { onClose: () => void }) {
  const live = useHasHost()
  const sample = useSessions()
  const setVeilActive = useView((view) => view.setVeilActive)
  const home = useHost((state) => state.home), epoch = useHost((state) => state.epoch)
  const selection = useRef(0)
  const historyOwner = useRef<HTMLDivElement>(null)
  const readOnlyMode = useRef(useView.getState().historyReadOnly).current
  const [query, setQuery] = useState('')
  const [listed, setListed] = useState<{home:string|null; epoch:number; rows:Listed[]|string} | null>(null)
  const [opened, setOpened] = useState<{ home: string | null; epoch: number; row: number; chosen: Listed; conversation: HistoryViewProps['conversation']; error: string | null } | null>(null)

  useEffect(() => {
    setOpened(null)
    setListed(null)
    setQuery('')
    if (!live) return
    let gone = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const when = (at: number, current: boolean) => (current ? 'Now' : `${dayLabel(at, Date.now())}, ${clockTime(at)}`)
    // While titles are being made, list again: a title that arrives replaces the first line in place.
    const load = (first: boolean) =>
      runCommand('history.list', readOnlyMode ? { discoveryOnly: true } : {}).then(
        ({ conversations, titling }) => {
          if (gone) return
          setListed({ home, epoch, rows:conversations.map(({ id, source, title, at, messages, current }) => ({ id, source, title, messages, when: when(at, current) })) })
          if (titling && titling > 0) timer = setTimeout(() => load(false), TITLING_EVERY)
        },
        (error: unknown) => {
          if (!gone && first) setListed({home, epoch, rows:listingRefusal(error)})
        },
      )
    load(true)
    return () => {
      gone = true
      selection.current++
      clearTimeout(timer)
    }
  }, [live, home, epoch, readOnlyMode])

  const open = async (row: number, chosen: Listed, readOnly = false) => {
    const ticket = ++selection.current
    setOpened({ home, epoch, row, chosen, conversation: live ? null : SAMPLE, error: null })
    if (!live) return
    // A late answer cannot cross the selected row or the host's source generation.
    const source = hostStore.getState()
    const stillSelected = () => {
      const current = hostStore.getState()
      return selection.current === ticket && useView.getState().veil === 'history' && current.home === source.home && current.epoch === source.epoch && current.link === 'open'
    }
    const settle = (change: { conversation: HistoryViewProps['conversation'] } | { error: string }) => {
      if (!stillSelected()) return
      setOpened((now) => (now?.chosen.id === chosen.id ? { ...now, ...change } : now))
    }
    const id = hobkinOfAgent(chosen.id)
    if (id && !readOnly) {
      try {
        await runCommand('hobkin.reopen', { id })
        if (!stillSelected()) return
        const view = useView.getState()
        view.closeVeil()
        view.openAgentCanvas(chosen.id)
        requestCanvasFocus('[data-agent-input]')
        return
      } catch (error) {
        if (!stillSelected()) return
        // An unavailable session remains readable from History.
        const message = reason(error)
        settle({ error: /no command named "?hobkin\.reopen/i.test(message) ? 'Restart hobkin to continue this conversation from History.' : message })
      }
    }
    runCommand('history.open', { id: chosen.id, ...(readOnly ? { discoveryOnly: true } : {}) }).then(
      (conversation) => settle({ conversation }),
      (error: unknown) => settle({ error: reason(error) }),
    )
  }

  const showing = opened && opened.home === home && opened.epoch === epoch ? opened : null
  const back = () => {
    if (!showing) return false
    selection.current++
    setVeilActive(showing.row)
    setOpened(null)
    return true
  }
  const all: Listed[] | string | null = live ? listed?.home === home && listed.epoch === epoch ? listed.rows : null : sample
  useLayoutEffect(() => {
    const owner = historyOwner.current
    if (!owner || !live) return
    const binding = { open: (id: string) => {
      if (showing || !Array.isArray(all)) return false
      const matches = all.filter(row => row.id === id)
      if (matches.length !== 1) return false
      setQuery('')
      const row = all.indexOf(matches[0]!)
      void open(row, matches[0]!, true)
      return true
    }, back }
    historySelections.set(owner, binding)
    return () => { if (historySelections.get(owner) === binding) historySelections.delete(owner) }
  })
  if (showing) return (
    <div ref={historyOwner} data-history-owner className="flex h-full min-h-0 flex-col">
      <HistoryView title={showing.chosen.title} when={showing.chosen.when} source={showing.chosen.source}
        conversation={showing.conversation} error={showing.error} onBack={back} onClose={onClose} />
    </div>
  )

  const rows = Array.isArray(all) ? all.filter(row => matchesHistory(row, query)) : all
  return (
    <div ref={historyOwner} data-history-owner className="flex min-h-0 flex-col">
      <div className="mx-auto w-full max-w-[664px] px-3 pt-3">
        <input autoFocus type="search" aria-label="Search conversation history" placeholder="Search by title or badge…" value={query}
          onChange={event => {
            setQuery(event.target.value)
            setVeilActive(0)
          }}
          className="w-full rounded-xl bg-surface-2 px-3 py-2 text-[14px]" />
      </div>
      <div role="listbox" aria-label="Earlier conversations" data-veil-list data-history-ready-list={Array.isArray(all) ? true : undefined} className="scroll-quiet min-h-0 overflow-y-auto px-3 pt-2 pb-4">
        <div className="mx-auto flex max-w-[640px] flex-col gap-0.5">
          {typeof rows === 'string' || !rows?.length ? (
            <p className="px-3 py-6 text-center text-[13px] text-muted-foreground">{typeof rows === 'string' ? rows : rows ? (query.trim() ? 'No matching conversations.' : 'No conversations yet.') : 'Looking for conversations…'}</p>
          ) : (
            rows.map((session, row) => (
              <Row key={session.id} row={row} onChoose={() => open(row, session, readOnlyMode)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] leading-tight">{session.title}</span>
                  <span className="block truncate text-[12px] text-muted-foreground">
                    {session.when} · {session.messages} messages
                  </span>
                </span>
                <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', badgeColors[session.source ?? 'main'])}>{historyBadge[session.source ?? 'main']}</span>
              </Row>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

function Row({ row, onChoose, children }: { row: number; onChoose: () => void; children: React.ReactNode }) {
  const active = useView((view) => view.veilActive === row)
  const setVeilActive = useView((view) => view.setVeilActive)

  return (
    <div
      role="option"
      aria-selected={active}
      data-veil-row
      data-active={active}
      onClick={onChoose}
      // The pointer and the arrows share one selection.
      onPointerMove={() => {
        if (!active) setVeilActive(row)
      }}
      className={cn(
        'flex w-full cursor-default items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors duration-[120ms] ease-[ease]',
        active && 'bg-surface-2',
      )}
    >
      {children}
    </div>
  )
}
