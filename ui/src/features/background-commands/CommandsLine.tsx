import { Check, SquareTerminal, X } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useStore } from 'zustand'
import { MAIN_ACTIVITY } from '#shared/protocol/activity.ts'
import type { BackgroundCommand } from '#shared/protocol/background-commands.ts'
import { Button } from '@/components/ui/button.tsx'
// The breathing dot of a running command is the tasks list's own (`aa-running`).
import '@/features/agent-activity/agent-activity.css'
import { CHAT_DROPS, useDrop } from '@/features/agent-activity/drop.ts'
import { useNow } from '@/features/chat/use-now.ts'
import { clockSeconds } from '@/features/reports/time.ts'
import { Stacked } from '@/features/schedules/ScheduleLine.tsx'
import { placeKey, placeOfAgent } from '@/features/schedules/schedules.ts'
import { useScheduleList } from '@/features/schedules/use-schedules.ts'
import { FoldLine, type FoldList } from '@/features/teams/FoldLine.tsx'
import { HOBKIN_HUE } from '@/features/work/child-summary.ts'
import { cn } from '@/lib/utils.ts'
import { createCommandActions, type CommandActionState, type CommandSend } from './actions.ts'
import { commandsCount, courseWords, isLive, listCounts, nameOf, orderCommands } from './commands.ts'
import { sendCommand, useBackgroundCommands } from './use-commands.ts'

/**
 * An agent's background commands (`109-background-commands`) as one of the lines under its header, beside its schedules:
 * how many run, "2 commands", its border breathing while one does. With none live it stays, still, and says how many
 * ended, for as long as the host keeps them. It opens every one, with its output and Stop. Nothing shows with none.
 *
 * `agentId` names the agent as the window does (`placeOfAgent`). `owner` names the line whose list opens: the main chat
 * and Hobkin's mind show the same commands, and each opens its own. Mount it in a positioned row, as `FoldLine` says.
 */
export function CommandsLine({ agentId, owner = agentId, hue }: { agentId: string; owner?: string; hue: number }) {
  const place = useMemo(() => placeOfAgent(agentId), [agentId])
  return <CommandsLineView owner={owner} commands={useBackgroundCommands(place)} hue={hue} />
}

/** The main chat's own commands, in a row under its schedules. Opening them closes the schedules, which hang in the same place. */
export function ChatCommands() {
  return (
    <div
      className="relative z-20 mx-4 flex shrink-0 justify-end not-empty:mb-1.5"
      onClickCapture={() => useScheduleList.getState().setOpen(placeKey({ kind: 'main' }), false)}
    >
      <CommandsLine agentId={MAIN_ACTIVITY} owner={CHAT_DROPS} hue={HOBKIN_HUE} />
    </div>
  )
}

/** The line for given commands, with no host. */
export function CommandsLineView({ owner, commands, hue, send = sendCommand }: { owner: string; commands: readonly BackgroundCommand[]; hue: number; send?: CommandSend }) {
  const ordered = useMemo(() => orderCommands(commands), [commands])
  const count = commandsCount(ordered)
  const empty = count === null
  useEffect(() => {
    if (empty) useDrop.getState().setOpen('commands', false, owner)
  }, [empty, owner])
  if (empty) return null

  const counts = listCounts(ordered)
  const list: FoldList = {
    title: 'Background commands',
    counts,
    label: 'Background commands, live ones first, then the newest',
    rows: <CommandRows commands={ordered} send={send} />,
  }
  return (
    <FoldLine
      drop="commands"
      owner={owner}
      faces={[{ key: 'icon', face: <SquareTerminal className="size-3.5 text-muted-foreground" /> }]}
      count={count}
      summary={`Background commands: ${counts}`}
      live={ordered.some(isLive)}
      hue={hue}
      list={list}
    />
  )
}

/** Every command's row. They are one run of keyed rows, so one that ends moves down with its output still open. */
function CommandRows({ commands, send }: { commands: readonly BackgroundCommand[]; send: CommandSend }) {
  const firstEnded = commands.findIndex((command) => !isLive(command))
  const rows: ReactElement[] = commands.map((command) => <CommandRow key={command.id} command={command} send={send} />)
  if (firstEnded >= 0) {
    rows.splice(
      firstEnded,
      0,
      <li key="ended lately" className="px-2 pt-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
        Ended lately
      </li>,
    )
  }
  return rows
}

const STATE_TONE: Record<BackgroundCommand['state'], string> = {
  running: 'font-medium text-[var(--hb-code-fg)]',
  stopping: 'text-foreground',
  succeeded: 'text-ok-fg',
  failed: 'text-bad-fg',
  stopped: 'text-muted-foreground',
}

/** One command: its name, how it stands, its time and exit, why it failed, its output on request, and Stop while it runs. */
function CommandRow({ command, send }: { command: BackgroundCommand; send: CommandSend }) {
  const [actions] = useState(() => createCommandActions({ id: command.id, send }))
  useEffect(() => () => actions.dispose(), [actions])
  const shown = useStore(actions)
  const outputButton = useRef<HTMLButtonElement>(null)
  const nameId = useId()
  const outputId = useId()
  const live = isLive(command)
  const stopping = command.state === 'stopping' || shown.sending

  // A natural exit can remove Stop while it has the keyboard. Move focus before React detaches it.
  const keepFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      if (button.ownerDocument.activeElement === button) outputButton.current?.focus({ preventScroll: true })
    }
  }, [])

  const pressStop = () => {
    // Stop is about to go, so a keyboard on it moves to the button that stays.
    if (shown.armed) outputButton.current?.focus({ preventScroll: true })
    void actions.stop()
  }

  return (
    <li data-background-command={command.id} className="flex min-w-0 items-start gap-2.5 rounded-xl px-2 py-2 text-[12px] leading-snug">
      <Mark state={command.state} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <span id={nameId} title={nameOf(command)} className={cn('min-w-0 flex-1 truncate text-[13px] font-medium', !live && 'text-muted-foreground')}>
            {nameOf(command)}
          </span>
          <span className={cn('shrink-0', STATE_TONE[command.state])}>{command.state}</span>
        </div>
        <Duration command={command} />
        {command.error ? <p className="break-words text-bad-fg">{command.error}</p> : null}
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Button
            ref={outputButton}
            size="xs"
            variant="outline"
            aria-expanded={shown.open}
            aria-controls={shown.open ? outputId : undefined}
            aria-describedby={nameId}
            onClick={() => void actions.toggle()}
          >
            Output
          </Button>
          {live ? (
            <Button
              ref={keepFocus}
              size="xs"
              variant="outline"
              disabled={stopping}
              aria-pressed={shown.armed}
              aria-describedby={nameId}
              onClick={pressStop}
              className={cn(shown.armed && 'border-destructive/50 text-destructive hover:text-destructive')}
            >
              <Stacked shown={stopping ? 2 : shown.armed ? 1 : 0} labels={['Stop', 'Click again to confirm', 'Stopping…']} />
            </Button>
          ) : null}
        </div>
        {/* A refusal says nothing once the command stops or ends anyway. */}
        {shown.refused && command.state === 'running' ? (
          <p role="alert" className="mt-1 break-words text-bad-fg">
            Could not stop it: {shown.refused}
          </p>
        ) : null}
        {shown.open ? <Output id={outputId} name={nameOf(command)} shown={shown} onRefresh={() => void actions.refresh()} /> : null}
      </div>
    </li>
  )
}

/** Only this label needs the clock, not the buttons or up to 32 KiB of output. */
function Duration({ command }: { command: BackgroundCommand }) {
  const now = useNow(true, isLive(command) ? 1000 : 60_000)
  return <span className="truncate text-muted-foreground tabular-nums">{courseWords(command, now)}</span>
}

/** What it printed when last read, with when that was. It is read again only by Refresh. A failed read leaves the last one. */
function Output({ id, name, shown, onRefresh }: { id: string; name: string; shown: CommandActionState; onRefresh: () => void }) {
  const { read, reading, unread } = shown
  const empty = read && !read.output.stdout && !read.output.stderr
  return (
    <div id={id} role="group" aria-label={`Output of ${name}`} className="mt-1.5 flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <Button size="xs" variant="outline" aria-busy={reading} onClick={onRefresh}>
          <Stacked shown={unread ? 1 : 0} labels={['Refresh', 'Try again']} />
        </Button>
        <span role="status" className="min-w-0 truncate text-muted-foreground tabular-nums">
          {reading ? 'Reading…' : read ? `Read at ${clockSeconds(read.at)}` : ''}
        </span>
      </div>
      {unread ? (
        <p role="alert" className="break-words text-bad-fg">
          Could not read its output: {unread}
        </p>
      ) : null}
      {read?.output.truncated ? <p className="text-muted-foreground">Only the newest output is kept.</p> : null}
      {empty ? <p className="text-muted-foreground">It has printed nothing.</p> : null}
      {read?.output.stdout ? <Stream label="stdout" text={read.output.stdout} /> : null}
      {read?.output.stderr ? <Stream label="stderr" text={read.output.stderr} /> : null}
    </div>
  )
}

/** One stream, opened at its newest line. It takes the keyboard, so the arrows scroll it. */
function Stream({ label, text }: { label: 'stdout' | 'stderr'; text: string }) {
  const box = useRef<HTMLPreElement>(null)
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text])
  return (
    <div className="min-w-0 rounded-xl bg-code-bg px-3 py-2 text-code-text shadow-[inset_0_0_0_1px_var(--hb-border)]">
      <p className="font-mono text-[11px] opacity-60">{label}</p>
      <pre
        ref={box}
        role="region"
        aria-label={label}
        tabIndex={0}
        className="scroll-quiet max-h-48 overflow-y-auto overscroll-contain font-mono text-[11.5px] leading-[1.6] [overflow-wrap:anywhere] whitespace-pre-wrap outline-none focus-visible:[box-shadow:0_0_0_2px_var(--hb-focus)]"
      >
        {text}
      </pre>
    </div>
  )
}

/** How a command stands, in a mark as a schedule's: a breathing dot, a still one while it stops, a check, a cross or an empty ring. */
function Mark({ state }: { state: BackgroundCommand['state'] }) {
  const live = state === 'running' || state === 'stopping'
  return (
    <span
      aria-hidden="true"
      className={cn(
        'mt-px grid size-4 shrink-0 place-items-center rounded-full',
        live && 'shadow-[inset_0_0_0_1.5px_var(--hb-code)]',
        state === 'succeeded' && 'bg-[var(--hb-code)]',
        (state === 'failed' || state === 'stopped') && 'shadow-[inset_0_0_0_1.5px_color-mix(in_oklab,var(--hb-border-strong)_70%,transparent)]',
      )}
    >
      {live ? <span className={cn('size-1.5 rounded-full bg-[var(--hb-code)]', state === 'running' && 'aa-running')} /> : null}
      {state === 'succeeded' ? <Check className="size-2.5 text-background" strokeWidth={3.5} /> : null}
      {state === 'failed' ? <X className="size-2.5 text-bad-fg" strokeWidth={3} /> : null}
    </span>
  )
}
