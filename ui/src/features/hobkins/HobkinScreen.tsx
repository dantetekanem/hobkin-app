import { interleaveActivity, type ActivityRow } from '@/integration/agent-activity.ts'
import { useIntegrationActivity } from './use-integration-activity.ts'
import { agentSlashLenses } from '@/app/chat-window.ts'
import { nativeEntryMatches } from '@/features/agent-activity/saved-authority.ts'
import { motion, useIsPresent } from 'motion/react'
import { Activity, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefCallback } from 'react'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import { projectSuggestion } from '#shared/protocol/hobkin-project.ts'
import { contextsOf, currentContext } from '#shared/protocol/context.ts'
import { Monitor } from 'lucide-react'
import { HOBKIN_MESSAGE_MAX, HOBKIN_TITLE_MAX, PERSISTENT_WARNING, hobkinAgentId, hobkinOfAgent, isLocalPiChat, type HobkinConversation, type HobkinSummary, type HobkinTurn } from '#shared/protocol/hobkins.ts'
import { splitAudioNotes } from '#shared/protocol/audio-note.ts'
import { sendAudioMessage } from '@/features/voice/audio-message.ts'
import { MessageRecordings } from '@/features/voice/AudioNotePlayback.tsx'
import { AudioNoteDraft, MicReadyButton } from '@/features/voice/AudioNoteDraft.tsx'
import { useAudioNote } from '@/features/voice/audio-note.ts'
import { audioNoteState, confirmAudioNote, restoreAudioNote, takeAudioNote } from '@/features/voice/audio-note-state.ts'
import { splitScreenDictationBlocks } from '#shared/protocol/screen-dictation.ts'
import { focusAgentsDock } from '@/app/AgentsDock.tsx'
import { useStill } from '@/app/still.ts'
import { useView } from '@/app/view-store.ts'
import { Pals } from '@/avatar/Pals.tsx'
import { AgentHood } from '@/components/Mark.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { useSplit } from '@/features/canvas-panel/use-board.ts'
import { useAgentJobs } from '@/features/agent-activity/agent-jobs.ts'
import { Arrivals, useArrival } from '@/features/agent-activity/arrive.ts'
import { ShowStamps, Stamped } from '@/features/agent-activity/Stamp.tsx'
import { AgentLines } from '@/features/agent-activity/AgentLines.tsx'
import { NewestMessageControl } from '@/features/agent-activity/NewestMessageControl.tsx'
import { atOf } from '@/features/agent-activity/steps.ts'
import { withRuns, type RunsRow } from '@/features/schedules/runs.ts'
import { ScheduleRunsItem } from '@/features/schedules/ScheduleRuns.tsx'
import { ScheduleWakeItem } from '@/features/schedules/ScheduleWake.tsx'
import { useScheduleRuns } from '@/features/schedules/use-schedule-runs.ts'
import { earlierRow, NEWEST_STEPS, useNewest, withEarlier } from '@/features/agent-activity/newest.ts'
import { mayHaveOlder, useOlderSteps } from '@/features/agent-activity/older-steps.ts'
import { useReadingPlace } from '@/features/agent-activity/reading-place.ts'
import { bubbleHeight, EarlierSteps, rowTextWidth, StepItem, StepJob, stepHeight, TRANSCRIPT_PROSE } from '@/features/agent-activity/StepView.tsx'
import { useAgentActivity, useStepsMood, type AgentActivity } from '@/features/agent-activity/use-agent-activity.ts'
import type { FollowStart } from '@/features/agent-activity/follow.ts'
import { useFollow } from '@/features/agent-activity/use-follow.ts'
import { useWindowedList, WindowedRows } from '@/features/agent-activity/windowed-list.tsx'
import { textHeight, windowedSteps } from '@/features/agent-activity/windowed-place.ts'
import { olderPlace, useOlderNearView } from '@/features/agent-activity/older-near.ts'
import { AttachmentTray, SentImages } from '@/features/chat/AttachmentTray.tsx'
import { QuotaWaitStrip } from '@/features/chat/QuotaWaitStrip.tsx'
import { StoredImages } from '@/features/chat/StoredImages.tsx'
import type { Attachment } from '@/features/chat/draft.ts'
import { MessageText } from '@/features/chat/markdown.ts'
import { ReplyText } from '@/features/chat/ReplyText.ts'
import { restoreQuotes, takeQuotes, withQuotes } from '@/features/selection/quotes.ts'
import { QuoteChips } from '@/features/selection/QuoteChips.tsx'
import { WorkingPulse } from '@/features/pulse/Pulse.tsx'
import { useAgent } from '@/app/running-agents.ts'
import { focusNewestStep, upToAgents, walkSteps } from '@/features/work/agent-keys.ts'
import { RunPart, RunTalk } from '@/features/work/RunPage.tsx'
import { StopAsk, useStopResult } from '@/features/work/StopAsk.tsx'
import { useAgentImages } from '@/features/work/agent-images.ts'
import { useAgentDraft } from '@/features/work/use-agent-draft.ts'
import { useAgentImageInput } from '@/features/work/use-agent-image-input.ts'
import { doingOf, hasHost, hueOf } from '@/lib/host/frame.ts'
import { changeLine } from '@/features/chat/change-line.ts'
import { sendChange } from '@/features/chat/send-change.ts'
import { hostStore, runCommand, useHasHost, useHost } from '@/lib/host/index.ts'
import { CommandError } from '@/lib/host/connection.ts'
import { sentAtArg } from '@/lib/host/state.ts'
import { tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import {
  firstMessageNext,
  newestToDress,
  pageReady,
  pageState,
  pageTurns,
  rowsForTurns,
  talkOpen,
  waitsForTurn,
  type Delivery,
  type PageRow,
  type PageState,
  type SendingNote,
  type SentNote,
  type ShownTurn,
  type TurnActivity,
} from './conversation.ts'
import { AgentPromptEditor } from '@/features/chat/PromptEditor.tsx'
import { SubagentActivity } from '@/features/teams/SubagentActivity.tsx'
import { openNavigator } from '@/features/teams/use-activity.ts'
import { ContinueButton, imagesLine, QueuedRows, SendButton } from '@/features/chat/TalkControls.tsx'
import { CONTINUE_WORDS, draftWithTakenBack, waitingRows, type TalkAgent, type TalkQueue } from '@/features/work/talk.ts'
import { useTalkControls } from '@/features/work/use-talk-controls.ts'
import { useGoing } from './going.ts'
import { PageHeader, pageGutter, PartFrame, splitSpring } from './PageHeader.tsx'
import { PagePresence } from './PagePresence.tsx'
import { replyRequestText } from './task-files.ts'
import { renderTaskFilesReply, ReplyActions, TaskFiles, taskFilesForTurn } from './TaskFiles.tsx'
import { AntigravityHandoffOffer } from './AntigravityHandoffOffer.tsx'
import { AutoresearchDashboard } from '@/features/autoresearch/AutoresearchDashboard.tsx'
import { useAutoresearchPanel } from '@/features/autoresearch/store.ts'
import { isDashboardCommand } from '@/features/autoresearch/widget.ts'
import { useNewHobkin } from './store.ts'
import { useShownGrid } from '@/app/grid-store.ts'
import { GridPages } from './GridPages.tsx'
import { usePane } from './pane.ts'
import { DictationButton, DictationStatus, useDictating } from '@/features/voice/DictationButton.tsx'
import { ScreenCaptureChips } from '@/features/voice/ScreenCaptureChips.tsx'
import { confirmSentScreenCaptures, restoreScreenCaptures, screenCapturesOf, takeScreenCaptures, useScreenCaptures } from '@/features/voice/screen-capture.ts'
import { isLocalVoiceChat } from '#shared/protocol/voice.ts'
import { inMacWindow } from '@/lib/native.ts'
import { localVoiceAgent } from '@/features/voice/store.ts'
import { useVoicePaneRef } from '@/features/voice/VoiceOverlay.tsx'
import { KEPT_PAGES, keptPage, keptPagesOn, useKeptPage, useShownPage } from './page-store.ts'
import { clearConfirmation, holdConfirmation, refuse, useConfirmation, useRefused, useSentNotes } from './sent-notes.ts'
import { timeOfTurn, useDrawnSteps, useHeldJobs, useNewestFirst, useWholeJobs } from './turn-steps.ts'
import { useConversation, useMarkSeen, usePageShown } from './use-conversation.ts'
import { usePalKind } from './use-pal.ts'
import { usePageSlash, type CommandAnswer } from '@/features/work/use-agent-slash.ts'
import { CommandAnswerCard } from '@/features/work/CommandAnswer.tsx'
import { AgentSlashOver } from '@/features/work/AgentSlashOver.tsx'
import { DeliveryMark } from '@/features/work/DeliveryMark.tsx'
import { RecentBrief } from './RecentBrief.tsx'
import { useRecentBrief } from './recent-brief.ts'

/**
 * Every agent's page, the one the frame opens for the agent screen (`034-durable-hobkins`, `021-agent-rendering`): a
 * durable Hobkin's, `hobkin:<id>`, and a run's. Its face, name, where it works and how it stands, with End; its lines;
 * then its conversation, with the steps of the turn in flight drawn as any agent's are; and the talk box. A durable
 * Hobkin's conversation is each turn's message and answer, and it lives on after each turn until it is ended. A run's is
 * its steps, and it ends with its work (`RunPage.tsx`). The user, 2026-11-25: "the UI of durable is much better, that
 * should be the only UI".
 *
 * Moving to another agent, durable or not, its own pieces cross-fade and the talk box stays in place. The page being left
 * stays until the next one can show whole, at most a moment (`useShownPage`; the user's call, 2026-11-26: "Wait, then
 * show it whole"): the next one is made ready unseen (`PreparePage`), and then it is drawn once, with what it has. With
 * `hobkin:kept-pages` on, the last pages left stay alive, hidden, and going back to one is instant (`KeptPage`).
 *
 * While a durable Hobkin's canvas is open the page forms a split with it (`040-canvas-board`): the page takes the chat's
 * place and the canvas the right side. The agents list is covered then, so the page's keys no longer lead to it.
 *
 * An open agent that shares the screen with others shows all their pages (`091-agents-in-a-grid`, `GridPages`). Going
 * from one page to more, or back, the one fades into the other.
 */
export function HobkinScreen() {
  // A screen on its way out keeps showing what it showed: the pages sharing it, or one.
  const present = useIsPresent()
  const grid = useShownGrid()
  const kept = useRef(grid)
  if (present) kept.current = grid
  const shown = kept.current
  return (
    <div className="relative h-full">
      <PagePresence>
        <Swap key={shown ? 'grid' : 'one'}>{shown ? <GridPages grid={shown} page={paneOf} /> : <OnePage />}</Swap>
      </PagePresence>
    </div>
  )
}

const paneOf = (agent: string) => <AgentPane agent={agent} />

/** One page or the grid, fading in over the other as the screen goes from one page to more or back. Leaving, it takes no keyboard. */
function Swap({ children }: { children: ReactNode }) {
  const present = useIsPresent()
  const going = useGoing()
  return (
    <motion.div
      className="absolute inset-0 flex flex-col"
      inert={!present}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: tween.enter }}
      exit={going}
    >
      {children}
    </motion.div>
  )
}

/** One agent's page alone on the agent screen. */
function OnePage() {
  // A screen on its way out keeps showing its own agent while the next one arrives, and the split it had.
  const present = useIsPresent()
  const openAgent = useView((view) => view.openAgent)
  const kept = useRef(openAgent)
  if (present) kept.current = openAgent
  const agentId = kept.current
  const id = hobkinOfAgent(agentId)
  const notes = useSentNotes()
  const splitNow = useSplit()
  const hasSplit = splitNow !== null
  const voiceSeat = useVoicePaneRef(present && splitNow ? `split:${splitNow.owner}` : undefined)
  const keptSplit = useRef(false)
  if (present) keptSplit.current = hasSplit
  const split = keptSplit.current
  const still = useStill()
  // The page on screen, and the one asked for while it gets ready. The talk box goes to the one asked for at once.
  const keep = keptPagesOn() ? KEPT_PAGES : 0
  const pages = useShownPage(agentId, { keep, frozen: !present })
  const shown = pages.shown
  // A page left keeps the split it had while it stays.
  const splits = useRef(new Map<string, boolean>())
  if (shown && shown === agentId) splits.current.set(shown, split)
  // A page made ready draws first the turns its preparation drew.
  const prepared = useRef<string | null>(null)
  if (pages.preparing) prepared.current = pages.preparing

  const pageOf = (agent: string) => {
    const pageId = hobkinOfAgent(agent)
    return pageId ? (
      <Part
        key={agent}
        id={pageId}
        split={splits.current.get(agent) ?? false}
        prepared={prepared.current === agent}
        sent={notes.sent[pageId] ?? NO_NOTES}
        sending={notes.sending[pageId] ?? null}
        recall={notes.recall}
      />
    ) : (
      <RunPart key={agent} agentId={agent} split={splits.current.get(agent) ?? false} />
    )
  }

  return (
    // In the split the page's gutter is the chat's, and it travels there with the split (`pageGutter`).
    <motion.div
      data-ui-drive-shown-agent={shown ?? undefined}
      data-chat-transcript-target={shown ? (shown.startsWith('hobkin:') ? `durable:${shown.slice(7)}` : `job:${shown}`) : undefined}
      className="relative flex h-full flex-col"
      onKeyDown={split ? undefined : upToAgents}
      initial={false}
      animate={{ '--page-gutter': pageGutter(split) }}
      transition={still ? { duration: 0 } : splitSpring(split)}
    >
      {/* Where the chat's header was, the window is dragged by the top of the page. */}
      {split ? <div data-tauri-drag-region className="select-none-chrome absolute inset-x-0 top-0 z-10 h-12" /> : null}
      {id ? <TurnStopAsk id={id} /> : agentId ? <StopAsk key={`stop:${agentId}`} runId={agentId} /> : null}
      <div ref={voiceSeat} className="relative min-h-0 flex-1">
        <PagePresence>
          {keep
            ? pages.mounted.map((agent) => (
                <KeptPage key={agent} agent={agent} shown={agent === shown}>
                  {pageOf(agent)}
                </KeptPage>
              ))
            : shown
              ? pageOf(shown)
              : null}
        </PagePresence>
        {pages.preparing ? (
          <PreparePage key={`prepare:${pages.preparing}`} agent={pages.preparing} notes={notes} onReady={pages.ready} />
        ) : null}
      </div>
      {id ? (
        <Talk
          key={agentId}
          id={id}
          showDictation={present && shown === agentId}
          split={split}
          sent={notes.sent[id] ?? NO_NOTES}
          sending={notes.sending[id] ?? null}
          onSending={(note) => notes.sendingTo(id, note)}
          onSent={(note) => notes.add(id, note)}
          onTakenBack={(noteIds) => notes.drop(id, noteIds)}
        />
      ) : agentId ? (
        <RunTalk key={`talk:${agentId}`} agentId={agentId} split={split} />
      ) : null}
    </motion.div>
  )
}

const NO_NOTES: readonly SentNote[] = []

/**
 * A page kept alive while another shows (the user's call, 2026-11-26: "Yes, last two"; behind `hobkin:kept-pages`).
 * Hidden, React Activity keeps its state and its elements and runs none of its effects: its watches are held here,
 * outside it, so the host keeps sending its whole steps, and going back to it draws nothing new. It fades out before it
 * hides and fades in as it shows again, as pages cross-fade. A conversation opens again where it was left (`useFollow`).
 */
function KeptPage({ agent, shown, children }: { agent: string; shown: boolean; children: ReactNode }) {
  const [hidden, setHidden] = useState(false)
  if (shown && hidden) setHidden(false)
  useHeldJobs(useKeptJobs(agent))
  return (
    <Activity mode={hidden ? 'hidden' : 'visible'}>
      <motion.div
        className="absolute inset-0 flex flex-col"
        inert={!shown}
        initial={false}
        animate={shown ? { opacity: 1, transition: tween.enter } : { opacity: 0, transition: tween.exit }}
        onAnimationComplete={(done: { opacity?: number }) => {
          if (done.opacity === 0) setHidden(true)
        }}
      >
        {children}
      </motion.div>
    </Activity>
  )
}

/** Every job a kept page watches: its lines' jobs, and a durable Hobkin's turns drawn and the one in flight. */
function useKeptJobs(agent: string): readonly string[] {
  const id = hobkinOfAgent(agent)
  const lines = useAgentJobs(agent)
  const { drawn } = useKeptPage(id)
  const live = useHost((state) => (id ? (state.snapshot.hobkins?.find((summary) => summary.id === id)?.run ?? null) : null))
  return useMemo(() => [...new Set([...lines, ...drawn, ...(live ? [live] : [])])], [lines, drawn, live])
}

/**
 * One durable Hobkin as the host has it, whether it is there (being started, alive, or ended), and whether its first
 * message is still to come.
 */
function useHobkin(id: string): { hobkin: HobkinSummary | undefined; state: PageState; connected: boolean; fresh: boolean } {
  const hobkin = useHost((state) => state.snapshot.hobkins?.find((summary) => summary.id === id))
  const ready = useHost((state) => state.snapshotReady && state.owner?.state === 'live')
  const connected = useHost((state) => hasHost(state) && state.link === 'open')
  const started = useNewHobkin((state) => state.started?.id === id)
  const known = useRef(false)
  if (hobkin) known.current = true

  const state = pageState(hobkin, { known: known.current, started, ready })
  return { hobkin, state, connected, fresh: firstMessageNext({ hobkin, started }) }
}

/** A stop of the turn in flight asked from the agents list asks on the page first. While the Hobkin waits there is nothing to stop. */
function TurnStopAsk({ id }: { id: string }) {
  const run = useHost((state) => state.snapshot.hobkins?.find((summary) => summary.id === id)?.run ?? null)
  return run ? <StopAsk key={run} runId={run} /> : null
}

interface PartProps {
  id: string
  split: boolean
  /** It was made ready unseen (`PreparePage`): it draws first the turns that drew. */
  prepared: boolean
  sent: readonly SentNote[]
  sending: SendingNote | null
  /** Takes what Hobkin kept of the notes the user added to these turns, for those the page no longer has. */
  recall: (id: string, turns: readonly HobkinTurn[]) => void
  /** Shown beside another screen (`HobkinBeside`): it is on screen though the agent screen is not open. */
  beside?: boolean
}

/** The Hobkin's own pieces: its header, its lines and its conversation. Leaving, they take no keyboard and no pointer. */
function Part({ id, split, prepared, sent, sending, recall, beside = false }: PartProps) {
  const present = useIsPresent()
  const { hobkin, state, connected, fresh } = useHobkin(id)
  const sourceUpdater = useHost((host) => host.snapshot.sourceUpdater)
  const ownerEpoch = hobkin && sourceUpdater?.id === id && sourceUpdater.createdAt === hobkin.createdAt ? sourceUpdater.epoch : undefined
  const onPage = useView((view) => view.screen === 'agent' && view.openAgent === hobkinAgentId(id)) || beside
  useMarkSeen(hobkin, onPage && present, connected)
  usePageShown(hobkin, onPage && present, connected)
  const { conversation, problem } = useConversation(id, hobkin, connected)
  // Each read brings back what the user added to its turns, so a page that lost its copy shows them again.
  useEffect(() => {
    if (conversation) recall(id, conversation.turns)
  }, [conversation, id, recall])

  const { read, turns, sending: shownSending } = useShownTurns(conversation, hobkin, sent, sending)
  // The live turn's steps: the one in flight, or the one just over until a read has its answer. The host keeps them.
  const liveRun = turns.find((turn) => turn.live)?.run ?? null
  const stepsMood = useStepsMood(liveRun)
  const contributions = useIntegrationActivity(id)
  const active = contributions.some(row => row.style === 'working')
  const mood = hobkin?.state === 'working' ? stepsMood : active ? 'thinking' : 'idle'

  return (
    <PartFrame identity={hobkin && ownerEpoch ? { agent: hobkinAgentId(id), createdAt: hobkin.createdAt, epoch: ownerEpoch } : undefined}>
      <Header id={id} hobkin={hobkin} state={state} mood={mood} split={split} active={active} />
      {/* Its tasks, schedules and loaded skills from all the turns Hobkin holds, in sight above the conversation, each
          opening over it: every agent's page has the same lines. Its agents are under its input (SubagentActivity). */}
      <AgentLines agentId={hobkinAgentId(id)} hue={hueOf(id)} className="mx-[var(--page-gutter,10%)]" />
      <Conversation
        id={id}
        split={split}
        prepared={prepared}
        turns={turns}
        contributions={contributions}
        cwd={hobkin?.cwd}
        sending={shownSending}
        problem={problem}
        // A Hobkin with no turn yet has no conversation to read: the page waits for its first message.
        loading={state === 'live' && read === null && !problem && !fresh}
      />
      {/* pi-autoresearch's dashboard, above the talk box as its widget is above Pi's editor (080-autoresearch). */}
      <AutoresearchDashboard id={id} hobkin={hobkin} connected={connected} liveRun={liveRun} turns={conversation?.turns ?? []} />
    </PartFrame>
  )
}

/**
 * The turns a page shows: those read, and before the first read answers, the turn in flight with the message that began
 * it. What waits for the turn in flight shows above the box until the turn reads it (`QueuedRows`), not among them.
 */
function useShownTurns(conversation: HobkinConversation | null, hobkin: HobkinSummary | undefined, sent: readonly SentNote[], sending: SendingNote | null) {
  const read = useMemo<HobkinConversation | null>(() => conversation ?? (hobkin?.run ? { hobkin, turns: [] } : null), [conversation, hobkin])
  const shownSent = useMemo(() => sent.filter((note) => !waitsForTurn(note, hobkin)), [sent, hobkin])
  const turns = useMemo(() => pageTurns(read, hobkin, shownSent), [read, hobkin, shownSent])
  return { read, turns, sending: sending && waitsForTurn(sending, hobkin) ? null : sending }
}

interface PrepareProps {
  agent: string
  /** Says the page can show whole. */
  onReady: (agent: string) => void
}

/**
 * The page asked for while the one being left stays: it watches and reads what the page will draw first, and draws
 * nothing. Once that is all there it says so, before the window paints.
 */
function PreparePage({ agent, notes, onReady }: PrepareProps & { notes: ReturnType<typeof useSentNotes> }) {
  const id = hobkinOfAgent(agent)
  return id ? (
    <PrepareHobkin agent={agent} id={id} sent={notes.sent[id] ?? NO_NOTES} sending={notes.sending[id] ?? null} onReady={onReady} />
  ) : (
    <PrepareRun agent={agent} onReady={onReady} />
  )
}

/** A run's page can show once the host sends its whole steps, or there is no host to wait for. */
function PrepareRun({ agent, onReady }: PrepareProps) {
  const whole = useWholeJobs(useAgentJobs(agent))
  const connected = useHost((state) => hasHost(state) && state.link === 'open')
  const ready = !connected || whole
  useLayoutEffect(() => {
    if (ready) onReady(agent)
  }, [ready, agent, onReady])
  return null
}

const NO_ENTRIES: readonly ActivityEntry[] = []

/**
 * The live turn's steps as its page draws them, made ready or shown: the older ones read from its run's saved session,
 * then its feed's, with when this window first saw each.
 */
function liveTurnSteps(activity: AgentActivity | null, cwd: string | undefined, older: readonly ActivityEntry[] = NO_ENTRIES): TurnActivity | null {
  if (!activity) return null
  const entries = older.length ? [...older, ...activity.entries] : activity.entries
  return { entries, cwd: activity.cwd ?? cwd, seenAt: (entry) => activity.timeOf(entry)?.seen }
}

/**
 * A durable Hobkin's page can show once its conversation is read and the turns it draws first, newest first, have their
 * steps, as the page will draw them (`ConversationRows`), and its lines' jobs are whole.
 */
function PrepareHobkin({ agent, id, sent, sending, onReady }: PrepareProps & { id: string; sent: readonly SentNote[]; sending: SendingNote | null }) {
  const { hobkin, state, connected, fresh } = useHobkin(id)
  const { conversation, problem } = useConversation(id, hobkin, connected)
  const { turns, sending: shownSending } = useShownTurns(conversation, hobkin, sent, sending)
  const run = turns.find((turn) => turn.live)?.run ?? null
  const cwd = hobkin?.cwd
  const activity = useAgentActivity(run)
  const [drawn, setDrawn] = useState<readonly string[]>(NO_TURNS)
  const runs = useMemo(() => (run && !drawn.includes(run) ? [...drawn, run] : drawn), [drawn, run])
  const { finished, known } = useDrawnSteps(id, runs, { live: run, cwd })
  const drawTurns = useMemo(() => rowsForTurns(turns), [turns])
  const rows = useMemo(() => {
    return drawTurns({ sending: shownSending, activity: liveTurnSteps(activity, cwd), finished })
  }, [drawTurns, shownSending, activity, cwd, finished])
  const settled = useNewestFirst(id, runs, setDrawn, { turns, rows, known, shown: null, window: NEWEST_STEPS })
  const lines = useWholeJobs(useAgentJobs(agent))
  const ready = pageReady({ connected, state, fresh, problem, read: conversation !== null, settled }) && (lines || !connected)
  useLayoutEffect(() => {
    if (ready) onReady(agent)
  }, [ready, agent, onReady])
  return null
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** What End says it does to a durable Hobkin, after the question. */
const HOBKIN_END = 'Its turn stops and it leaves the list. Its conversation stays on disk.'

/** The Hobkin's header: its face, its name, renamed in place, and what it runs on. */
function Header({ id, hobkin, state, mood, split, active }: { id: string; hobkin: HobkinSummary | undefined; state: PageState; mood: ReturnType<typeof doingOf>['mood']; split: boolean; active: boolean }) {
  const working = active || hobkin?.state === 'working'
  const agent = useAgent(hobkinAgentId(id))
  const pal = usePalKind(id, hobkin)
  const warning = useNewHobkin((store) => store.started?.id === id ? store.started.warning : null)
  const status = useStopResult(hobkin?.run ?? null) ?? warning
  const starting = useNewHobkin(store => store.started?.id === id)
  const title = hobkin?.title ?? (state === 'starting' ? (starting ? 'Starting the new Hobkin' : 'Opening conversation…') : 'This Hobkin has ended')
  const rename = useMemo(() => {
    const send = async (title: string) => {
      await runCommand('hobkin.rename', { id, title })
    }
    return { max: HOBKIN_TITLE_MAX, send }
  }, [id])
  // How full its context is: its turn's while one runs, else its last turn's (083-context-meter).
  const live = useHost((state) => (hobkin?.run ? contextsOf(state.snapshot)[hobkin.run] : undefined))
  const context = currentContext(live, hobkin?.context)
  return (
    <PageHeader
      agentId={hobkinAgentId(id)}
      conversationControl={hobkin && isLocalVoiceChat(hobkin) ? <MicReadyButton target={hobkinAgentId(id)} /> : null}
      split={split}
      face={
        // On Claude Code or Antigravity the companion pal stands beside the face, and while it waits long they fall asleep together.
        pal ? (
          <Pals pal={pal} id={id} hue={hueOf(id)} size={48} mood={mood} working={working} restingSince={!working && hobkin?.waiting ? Date.parse(hobkin.waiting.since) : undefined} />
        ) : (
          <AgentHood hue={hueOf(id)} size={48} mood={mood} working={working} />
        )
      }
      title={title}
      rename={hobkin ? rename : undefined}
      agent={agent}
      externalWorker={hobkin?.machine?.name}
      end={hobkin ? { ready: true, why: hobkin.machine && hobkin.run ? `Hobkin requests a stop on ${hobkin.machine.name}. The conversation stays open until the worker answers.` : HOBKIN_END } : null}
      status={status}
      context={context}
      conversation={hobkin ? { bytes: hobkin.sessionBytes, startedAt: hobkin.createdAt } : null}
    />
  )
}

/** A row of the conversation, a run of its schedules, or the row that reads the live turn's older steps from its run's saved session. */
type ShownRow = PageRow | ActivityRow | RunsRow | { kind: 'older'; key: 'older' }

/** When a row happened, for the schedules' runs to stand among the rows (`withRuns`). Thinking is now, after every run. */
function rowTime(row: PageRow | ActivityRow): number | null {
  if (row.kind === 'thinking') return Infinity
  if (row.kind === 'step') return atOf(row.step) ?? null
  return row.at
}
const OLDER_ROW: ShownRow = { kind: 'older', key: 'older' }
const NO_TURNS: readonly string[] = []

interface ConversationProps {
  /** The Hobkin's id: how many of its newest rows are drawn is kept by it. */
  id: string
  /** Shown beside a canvas or review panel: user bubbles take the column's full width instead of capping at 72%. */
  split: boolean
  /** It was made ready unseen: it draws first the turns that drew, kept with its page. */
  prepared: boolean
  contributions: readonly ActivityRow[]
  turns: readonly ShownTurn[]
  cwd?: string
  /** The message on its way to the host now. */
  sending: SendingNote | null
  problem: string | null
  loading: boolean
}

/**
 * Each turn's message, its steps and its answer, oldest at the top, and the turn in flight last. It opens at the newest
 * and stays there as steps arrive, unless the user scrolled up to read. Up and Down walk it, as an agent's steps. A Hobkin
 * with no turn yet has nothing here until its first message is sent. Each row keeps its key while the host catches up
 * with a message sent (`pageRows`), so none is drawn twice. Every row says when it happened, in a column at its left. It
 * reads the turns' steps itself, so a step draws the conversation alone: the live turn's, and those of each turn that is
 * over from the time it is drawn (`turn-steps.ts`). It draws its turns newest first, so it watches and reads only the
 * turns that reach its newest rows (`useNewestFirst`).
 */
const Conversation = memo(function Conversation(props: ConversationProps) {
  // With the switch `hobkin:windowed-steps` on, only the rows in view and a view's height around them are drawn.
  return windowedSteps() ? <WindowedConversation {...props} /> : <ConversationRows {...props} />
})

function ConversationRows({ id, split, prepared, turns, contributions, cwd, sending, problem, loading }: ConversationProps) {
  const still = useStill()
  const live = useHasHost()
  // A kept page opens again where the reader left it (`KeptPage`). Hiding runs this cleanup before the page is hidden.
  const left = useRef<FollowStart | undefined>(undefined)
  const scroll = useFollow({ start: () => left.current })
  const pinned = useRef(scroll.pinned)
  pinned.current = scroll.pinned
  useLayoutEffect(() => {
    const element = scroll.scroller.current
    return () => {
      if (element) left.current = { following: pinned.current, top: element.scrollTop }
    }
  }, [scroll.scroller])
  // The live turn's feed keeps its newest steps. The ones it let go are read from its run's saved session, a page at a
  // time, and come after the turn's message, where the row that reads them stands.
  const run = turns.find((turn) => turn.live)?.run ?? null
  const activity = useAgentActivity(run)
  const job = live && activity && !activity.sample ? run : null
  const older = useOlderSteps(job)
  const saved = earlierRow(0, { more: older.more, loading: older.loading, mayHaveOlder: job !== null && mayHaveOlder(activity?.entries) })
  const offersOlder = saved !== null
  // The steps of each turn drawn so far, the one in flight among them, so they stay when it ends (`useNewestFirst`).
  const [drawn, setDrawn] = useState<readonly string[]>(() => (prepared ? keptPage(id).drawn : NO_TURNS))
  const turnsWithSteps = useMemo(() => (run && !drawn.includes(run) ? [...drawn, run] : drawn), [drawn, run])
  const { finished, known } = useDrawnSteps(id, turnsWithSteps, { live: run, cwd })
  // A step reads a whole output from its own turn's run, and its times as that run's.
  const jobOf = (turnRun: string) => (turnRun === run ? job : live ? turnRun : null)
  const timeOfStep = (turnRun: string) => (turnRun === run && activity ? activity.timeOf : timeOfTurn(turnRun))
  // Each run of the Hobkin's schedules stands where it happened, from Hobkin's record of them (056).
  const runs = useScheduleRuns({ kind: 'hobkin', id })
  const drawTurns = useMemo(() => rowsForTurns(turns), [turns])
  const rows = useMemo(() => {
    const said = drawTurns({ sending, activity: liveTurnSteps(activity, cwd, older.steps), finished })
    const page = drawnRows(withRuns(interleaveActivity(said, contributions, rowTime), runs, rowTime))
    return offersOlder && job ? withEarlier(page, (row) => row.kind === 'step' && row.key.startsWith(`${job}:`), OLDER_ROW) : page
  }, [drawTurns, sending, activity, older.steps, cwd, offersOlder, job, runs, finished, contributions])
  // A long conversation draws only its newest rows, with a row above them for the ones before (newest.ts). The step
  // being read stays where it was when older steps come.
  const newest = useNewest(id, rows, { pinned: scroll.pinned, scroller: scroll.scroller, matches: (row, run, id) => row.kind === 'step' && row.run === run && row.step.entries.some(entry => nativeEntryMatches(run, entry, id)) })
  useNewestFirst(id, turnsWithSteps, setDrawn, { turns, rows, known, shown: newest.shown, window: NEWEST_STEPS })
  // Only the newest words ask an integration for glosses (093-reply-glosses).
  const dressable = useMemo(() => newestToDress(rows), [rows])
  const holdPlace = useReadingPlace(scroll.scroller, older.steps)
  const readOlder = () => {
    holdPlace()
    newest.toCome()
    older.loadMore()
  }

  return (
    // Keep the top fade mask on a non-scrolling wrapper: masking an overflow-y scroll layer directly triggers stale WebKit repaints on scroll.
    <div className="relative flex min-h-0 flex-1 flex-col [mask-image:linear-gradient(to_bottom,transparent,black_20px)]">
      <div
        ref={scroll.scroller}
        onScroll={scroll.onScroll}
        className="scroll-quiet relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-y-none px-[var(--page-gutter,10%)]"
      >
        <ol ref={scroll.content} data-agent-exchange onKeyDown={walkSteps} aria-label="The conversation" className="mt-auto flex flex-col gap-3 pt-2 pb-3">
          {newest.earlier ? <EarlierSteps row={{ kind: 'held', count: newest.earlier }} onMore={newest.more} /> : null}
          <ShowStamps>
            {/* The rows drawn with the page are simply there. Later ones arrive, and nothing leaves with a motion. */}
            <Arrivals>
              {newest.shown.map((row) =>
                row.kind === 'older' ? (
                  saved ? <EarlierSteps key={row.key} row={saved} onMore={readOlder} /> : null
                ) : row.kind === 'said' ? (
                  <Said key={row.key} text={row.text} images={row.images} stored={row.stored} id={id} at={row.at} delivery={row.delivery} from={row.from} fullWidth={split} ask={dressable.has(row.key)} />
                ) : row.kind === 'wake' ? (
                  <ScheduleWakeItem key={row.key} wake={row.wake} at={row.at} />
                ) : row.kind === 'step' ? (
                  // The same element whether its turn is in flight or over, so a step keeps its place as its turn ends.
                  <StepJob.Provider key={row.key} value={jobOf(row.run)}>
                    <StepItem renderSays={renderTaskFilesReply} step={row.step} timeOf={timeOfStep(row.run)} ended={row.ended} glossSurface="durable" glossAsk={dressable.has(row.key)} transcriptTarget={`durable:${id}`} />
                  </StepJob.Provider>
                ) : row.kind === 'answer' ? (
                  <Answer key={row.key} id={id} turn={row.turn} finished={finished} at={row.at} ask={dressable.has(row.key)} />
                ) : row.kind === 'integration' ? (
                  <IntegrationItem key={row.key} row={row} />
                ) : row.kind === 'schedule' ? (
                  <ScheduleRunsItem key={row.key} row={row} />
                ) : null,
              )}
            </Arrivals>
          </ShowStamps>
          {loading ? <li className="self-center text-[13px] text-muted-foreground">Reading the conversation.</li> : null}
          {problem ? (
            <li role="alert" className="self-center text-[13px] text-bad-fg">
              The conversation could not be read: {problem}
            </li>
          ) : null}
        </ol>
        {/* Stays just above the talk box while the user reads further up, and takes them back to the newest. */}
        <div className="pointer-events-none sticky bottom-3 z-10 flex h-0 justify-center">
          <NewestMessageControl pinned={scroll.pinned} onJump={scroll.jumpToLatest} still={still} />
        </div>
      </div>
    </div>
  )
}

/** External text has no message id, reply actions, markup parser, gloss hooks or model turn. */
function IntegrationItem({ row }: { row: ActivityRow }) {
  const working = row.style === 'working'
  return (
    <li data-step="note" tabIndex={-1} className={cn('w-full min-w-0 text-left', STEP)}>
      <Stamped at={row.at} line="note">
        <div className="flex min-w-0 items-center gap-2 text-[12px] text-muted-foreground">
          {working ? <span aria-hidden="true" className="aa-running size-1.5 shrink-0 rounded-full bg-current" /> : null}
          <span className="truncate" title={row.title}>{row.title}</span>
        </div>
        <p role={working ? 'status' : undefined} className={cn('whitespace-pre-wrap [overflow-wrap:anywhere]',
          row.style === 'reply' ? TRANSCRIPT_PROSE : 'text-[13px] leading-snug', row.style === 'step' && 'text-muted-foreground')}>
          {row.text}
        </p>
      </Stamped>
    </li>
  )
}

const rowKey = (row: ShownRow) => row.key
/**
 * How tall a row not drawn yet is guessed to be in a list `width` pixels wide: a message and an answer by their words, a
 * step as StepView guesses it, anything else at one row. Rows are measured as they are drawn, and kept, so a guess
 * counts only until then.
 */
function rowHeight(row: ShownRow, width: number, fullWidth = false): number {
  if (row.kind === 'said') return bubbleHeight(row.text, width, fullWidth)
  if (row.kind === 'answer') return (row.turn.reply ? textHeight(row.turn.reply, rowTextWidth(width) * 0.92) : 0) + (whyOf(row.turn) ? 20 : 0) + (row.turn.antigravityHandoff ? 84 : 0)
  if (row.kind === 'step') return stepHeight(row.step, width)
  if (row.kind === 'integration') return 22 + textHeight(row.text, rowTextWidth(width))
  return 36
}
/** Every row drawn is one the keyboard can stand on. */
const canStand = () => true
/** The rows the conversation draws. That the Hobkin thinks is said by the line over its talk box (`WorkingLine`), not by a row. */
const drawnRows = (rows: readonly ShownRow[]): readonly ShownRow[] => rows.filter((row) => row.kind !== 'thinking')
/** The list's own gap and padding: `gap-3 pt-2 pb-3`. */
const SPACING = { gap: 12, top: 8, bottom: 12 }

/**
 * The conversation drawn windowed, with the switch `hobkin:windowed-steps` on (windowed-list.tsx): only the rows in
 * view and a view's height around them, the newest always, and spacers for the rest. Its turns' steps are read as their
 * rows come into view (`useNewestFirst` with the rows drawn). There is no "Show 40 more": the live turn's older steps
 * are read from its run's saved session by themselves as the place they go comes near the view, and asked again as the
 * feed lets steps go only while they are in view or near it.
 */
function WindowedConversation({ id, split, prepared, turns, contributions, cwd, sending, problem, loading }: ConversationProps) {
  const still = useStill()
  const live = useHasHost()
  const run = turns.find((turn) => turn.live)?.run ?? null
  const activity = useAgentActivity(run)
  const job = live && activity && !activity.sample ? run : null
  const [olderNear, setOlderNear] = useState(false)
  const older = useOlderSteps(job, { follows: olderNear })
  const saved = earlierRow(0, { more: older.more, loading: older.loading, mayHaveOlder: job !== null && mayHaveOlder(activity?.entries) })
  const [drawn, setDrawn] = useState<readonly string[]>(() => (prepared ? keptPage(id).drawn : NO_TURNS))
  const turnsWithSteps = useMemo(() => (run && !drawn.includes(run) ? [...drawn, run] : drawn), [drawn, run])
  const { finished, known } = useDrawnSteps(id, turnsWithSteps, { live: run, cwd })
  const schedules = useScheduleRuns({ kind: 'hobkin', id })
  const drawTurns = useMemo(() => rowsForTurns(turns), [turns])
  const rows = useMemo(() => {
    const said = drawTurns({ sending, activity: liveTurnSteps(activity, cwd, older.steps), finished })
    return drawnRows(withRuns(interleaveActivity(said, contributions, rowTime), schedules, rowTime))
  }, [drawTurns, sending, activity, older.steps, cwd, schedules, finished, contributions])
  const estimate = useCallback((row: ShownRow, width: number) => rowHeight(row, width, split), [split])
  const list = useWindowedList({ name: hobkinAgentId(id), rows, keyOf: rowKey, estimate, walkable: canStand, spacing: SPACING, activityIdentity: (row, run, id) => row.kind === 'step' && row.run === run && row.step.entries.some(entry => nativeEntryMatches(run, entry, id)) })
  const { scroll } = list
  useNewestFirst(id, turnsWithSteps, setDrawn, { turns, rows, known, shown: list.shown, window: NEWEST_STEPS })
  // Only the newest words ask an integration for glosses (093-reply-glosses).
  const dressable = useMemo(() => newestToDress(rows), [rows])

  // The live turn's older steps go before its first step: the pages read so far, then the feed.
  const place = useMemo(() => {
    const first = job ? rows.findIndex((row) => row.kind === 'step' && row.key.startsWith(`${job}:`)) : -1
    const read = new Set(older.steps.map((step) => `${job}:${step.id}`))
    return olderPlace(rows, first, (key) => read.has(key))
  }, [rows, job, older.steps])
  useOlderNearView({
    inView: list.inView,
    place,
    reads: saved?.kind === 'saved' && !saved.loading,
    oldest: older.steps[0]?.id ?? activity?.entries[0]?.id ?? null,
    loadMore: older.loadMore,
    setNear: setOlderNear,
  })

  const timeOf = activity?.timeOf
  const draw = useCallback(
    (row: ShownRow) =>
      row.kind === 'said' ? (
        <Said text={row.text} images={row.images} stored={row.stored} id={id} at={row.at} delivery={row.delivery} from={row.from} fullWidth={split} ask={dressable.has(row.key)} />
      ) : row.kind === 'wake' ? (
        <ScheduleWakeItem wake={row.wake} at={row.at} />
      ) : row.kind === 'step' ? (
        // A step reads a whole output from its own turn's run, and its times as that run's.
        <StepJob.Provider value={row.run === run ? job : live ? row.run : null}>
          <StepItem renderSays={renderTaskFilesReply} step={row.step} timeOf={row.run === run && timeOf ? timeOf : timeOfTurn(row.run)} ended={row.ended} glossSurface="durable" glossAsk={dressable.has(row.key)} />
        </StepJob.Provider>
      ) : row.kind === 'answer' ? (
        <Answer id={id} turn={row.turn} finished={finished} at={row.at} ask={dressable.has(row.key)} />
      ) : row.kind === 'integration' ? (
        <IntegrationItem row={row} />
      ) : row.kind === 'schedule' ? (
        <ScheduleRunsItem row={row} />
      ) : null,
    [id, split, run, job, live, timeOf, finished, dressable],
  )

  return (
    // Keep the top fade mask on a non-scrolling wrapper: masking an overflow-y scroll layer directly triggers stale WebKit repaints on scroll.
    <div className="relative flex min-h-0 flex-1 flex-col [mask-image:linear-gradient(to_bottom,transparent,black_20px)]">
      <div
        ref={scroll.scroller}
        onScroll={scroll.onScroll}
        // WebKit anchors no scroll here today; one that will must not move the view a second time (windowed-list.tsx).
        className="scroll-quiet relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-y-none px-[var(--page-gutter,10%)] [overflow-anchor:none]"
      >
        <ol ref={scroll.content} data-agent-exchange onKeyDown={walkSteps} aria-label="The conversation" className="mt-auto flex flex-col gap-3 pt-2 pb-3">
          <ShowStamps>
            {/* The rows drawn with the page are simply there. A row new to it arrives, and one scrolled back to does not. */}
            <WindowedRows list={list} draw={draw} />
          </ShowStamps>
          {loading ? <li className="self-center text-[13px] text-muted-foreground">Reading the conversation.</li> : null}
          {problem ? (
            <li role="alert" className="self-center text-[13px] text-bad-fg">
              The conversation could not be read: {problem}
            </li>
          ) : null}
        </ol>
        {/* Stays just above the talk box while the user reads further up, and takes them back to the newest. */}
        <div className="pointer-events-none sticky bottom-3 z-10 flex h-0 justify-center">
          <NewestMessageControl pinned={scroll.pinned} onJump={scroll.jumpToLatest} still={still} />
        </div>
      </div>
    </div>
  )
}

// No CSS containment on transcript rows: WebKit isolated layers inside a scrolling transcript can skip dirty-rect repaints on scroll.
const STEP = 'rounded-[18px] outline-none focus-visible:[box-shadow:0_0_0_2px_var(--hb-focus)]'

/**
 * What began a turn, or what the user added while it worked. The user's own words sit on their side, marked as on an
 * agent's page with how far they have got. Words another Hobkin sent (`from`) are an agent's, so they keep to the left,
 * outlined, under who sent them. The row spans the page, so its time stands in the column with the others, and the
 * bubble takes the keyboard's ring.
 */
function Said({ text, images, stored, id, at, delivery, from = null, fullWidth = false, ask = false }: { text: string; images?: readonly Attachment[]; stored?: { run: string; row: string; count: number }; id: string; at: number | null; delivery: Delivery | null; from?: string | null; fullWidth?: boolean; ask?: boolean }) {
  const arrival = useArrival()
  const split = useMemo(() => splitScreenDictationBlocks(text), [text])
  const { text: words, audioNotes } = useMemo(() => from ? { text: split.text } : splitAudioNotes(split.text), [from, split.text])
  const inlineReceipt = Boolean(audioNotes && delivery && delivery !== 'unconfirmed')
  const receipt = <DeliveryMark delivery={delivery} why="The turn ended without a confirmed receipt." inline={inlineReceipt} />
  const captureFrames = split.captures.reduce((total, item) => total + item.frames, 0)
  return (
    <li data-step="note" tabIndex={-1} className={cn('group w-full min-w-0 outline-none', arrival)}>
      <Stamped at={at} line={from ? 'from' : 'bubble'}>
        <div
          className={cn(
            'relative w-fit rounded-2xl px-3.5 py-2 text-left text-[15px] leading-relaxed break-words group-focus-visible:[box-shadow:0_0_0_2px_var(--hb-focus)]',
            !audioNotes && 'has-[[data-delivery-check]]:pr-7',
            fullWidth ? 'max-w-full' : 'max-w-[72%]',
            from ? 'rounded-bl-md border border-border' : 'ml-auto rounded-br-md bg-secondary',
          )}
        >
          {from ? <p className="mb-1 text-[11px] leading-normal text-muted-foreground">From {from}</p> : null}
          {captureFrames > 0 ? (
            <p className="mb-1 flex items-center gap-1.5 text-[11.5px] leading-normal text-muted-foreground">
              <Monitor aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
              <span>Screen capture · {captureFrames === 1 ? '1 screenshot' : `${captureFrames} screenshots`}</span>
            </p>
          ) : null}
          {images?.length ? <SentImages attachments={images} /> : stored ? <StoredImages messageId={stored.row} count={stored.count} durable={{ id, run: stored.run, row: stored.row }} /> : null}
          {words ? (
            <div>
              {/* The user's own words may come back with fixes (093-reply-glosses); another Hobkin's note shows as sent. */}
              {from ? <MessageText text={words} role="user" /> : <ReplyText text={words} surface="durable" role="user" ask={ask} />}
            </div>
          ) : null}
          {audioNotes && (
            <div className={words || images?.length || stored ? 'mt-1.5' : undefined}>
              <MessageRecordings notes={audioNotes} receipt={inlineReceipt ? receipt : undefined} />
            </div>
          )}
          {!inlineReceipt && receipt}
        </div>
      </Stamped>
    </li>
  )
}

/** Why a turn shows no answer, or what went wrong with it. Null for an answer that needs no word. */
function whyOf(turn: ShownTurn): string | null {
  const detail = turn.error ? `: ${turn.error}` : '.'
  if (turn.status === 'failed') return `This turn failed${detail}`
  if (turn.status === 'interrupted') return `This turn was cut off${detail}`
  if (turn.status === 'running') return 'Still at work when this was read.'
  return turn.reply ? null : 'It ended without an answer.'
}

/** A finished turn's answer, or why it has none, timed by when the turn ended. */
function Answer({ id, turn, finished, at, ask = false }: { id: string; turn: ShownTurn; finished: Readonly<Record<string, TurnActivity>>; at: number | null; ask?: boolean }) {
  const summary = useMemo(() => turn.status === 'completed' ? taskFilesForTurn(turn, finished) : null, [turn, finished])
  const canSend = (state: ReturnType<typeof hostStore.getState>) => state.link === 'open' && state.snapshot.hobkins?.some(h => h.id === id && h.state === 'waiting' && h.turns === turn.n) === true
  const current = useHost(canSend)
  // Older replies can contain a routing marker. Hide the marker in history; never act on it.
  const suggestion = useMemo(() => turn.status === 'completed' && turn.from?.kind === 'user' && turn.reply ? projectSuggestion(turn.reply) : null, [turn])
  const reply = suggestion && turn.reply ? turn.reply.slice(0, turn.reply.lastIndexOf('```hobkin-project')).trimEnd() : summary?.text ?? turn.reply
  const request = async (words: string, shipping: boolean) => {
    if (!canSend(hostStore.getState())) throw new Error('This task is no longer the latest reply.')
    const text = replyRequestText(words, shipping, turn.n)
    await runCommand('hobkin.say', { id, text, noteId: crypto.randomUUID() })
  }
  const why = whyOf(turn)
  const wentWrong = turn.status === 'failed' || turn.status === 'interrupted'
  return (
    <li data-step="says" data-chat-message-target={`durable:${id}`} data-chat-message-id={turn.status==='completed'?turn.run:undefined} data-agent-answer-turn={turn.n} data-agent-answer-run={turn.run} tabIndex={-1} className={cn('w-full min-w-0 text-left', STEP)}>
      <Stamped at={at} line={turn.reply ? 'text' : 'note'}>
        {reply ? (
          <div className={TRANSCRIPT_PROSE}>
            <ReplyText text={reply} surface="durable" ask={ask} />
          </div>
        ) : null}
        {summary?.files.length ? <TaskFiles summary={summary} /> : null}
        {current && turn.status === 'completed' && reply && <ReplyActions reply={reply} action={summary?.files.length ? summary.action : undefined} request={request} />}
        {why ? <p className={cn('text-[13px] leading-snug', wentWrong ? 'text-bad-fg' : 'text-muted-foreground', turn.reply && 'mt-1.5')}>{why}</p> : null}
        {current && turn.antigravityHandoff ? <AntigravityHandoffOffer key={turn.run} id={id} fromRun={turn.run} handoff={turn.antigravityHandoff} /> : null}
      </Stamped>
    </li>
  )
}

/**
 * While the Hobkin's turn is in flight: its working line while the host sends the run's pulse, else that it thinks. The
 * line says a verb for what the agent is doing, from the lists Settings keeps (`WorkingPulse`). It stands just above the
 * talk box for the whole turn, under what waits for that turn, so it never moves the conversation as steps come and go
 * (the user, 2026-11-29: "thinking should be always above the input, steer needs to go over that").
 */
function WorkingLine({ run }: { run: string | null }) {
  return (
    <p role="status" className="mb-[6px] flex min-w-0 items-center gap-2 pb-1.5 text-[13px] text-muted-foreground">
      <span className="aa-running size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
      <WorkingPulse run={run} fallback="Thinking" activeFallback className="min-w-0 truncate" />
    </p>
  )
}

/**
 * The talk box, at the bottom for as long as the Hobkin lives. While it waits a message starts its next turn, its first
 * one included; while it works the message reaches the turn in flight. It takes the keyboard when clicked, or when the
 * page is entered for it. Under it is only what the user cannot see otherwise: a refusal, or that nothing can be sent.
 */
interface TalkProps {
  id: string
  /** A visible agent composer, alone or in a grid, can start dictation. */
  showDictation?: boolean
  /** The review pane owns Escape for navigation, rather than the generic double-Escape turn stop. */
  escapeReturnsToReview?: boolean
  split: boolean
  /** What the user sent from the page, and the message on its way now: what waits for the turn in flight shows above the box. */
  sent: readonly SentNote[]
  sending: SendingNote | null
  onSending: (note: SendingNote | null) => void
  onSent: (note: SentNote) => void
  /** Notes the user took back into the box, by their ids. */
  onTakenBack: (noteIds: readonly string[]) => void
}

function Talk({ id, showDictation, escapeReturnsToReview, split, sent, sending, onSending, onSent, onTakenBack }: TalkProps) {
  const { hobkin, state, connected, fresh } = useHobkin(id)
  const home = useHost((host) => host.home)
  const unconfirmed = useConfirmation(home, id)
  // Beside another agent, the page has about the split's width or less (`091-agents-in-a-grid`).
  const pane = usePane()
  const narrow = split || pane?.narrow === true
  // Images pasted or dropped on the box go with the words, as in the main input.
  const agent = hobkinAgentId(id)
  const images = useAgentImageInput(agent, !hobkin?.machine)
  const [draft, setDraft] = useAgentDraft(agent)
  const local = useHost(host => Boolean(showDictation && localVoiceAgent(host, id)))
  const dictating = useDictating(agent)
  const present = useIsPresent()
  const previewing = useView((view) => Boolean(view.previewReturn || view.previewFrom))
  // A kept page, another pane or a keyboard preview isn't an opened conversation.
  const selected = useView(view => view.screen === 'agent' && view.openAgent === agent &&
    !view.previewReturn && !view.previewFrom && !view.spotlight && !view.veil)
  const audio = useAudioNote(agent, selected && local && connected && inMacWindow() && navigator.userActivation?.hasBeenActive !== false)
  const audioBusy = audio.recording || audio.sending
  useEffect(() => {
    if (audio.recording && !local) audio.cancel()
  }, [audio.recording, audio.cancel, local])
  const [problem, setProblem] = useState<string | null>(null)
  /** What a /model or /effort line did, under the box. */
  const [said, setSaid] = useState<string | null>(null)
  /** Claude Code's answer to an info command such as /usage, over the box until closed (079-claude-code-commands). */
  const [answer, setAnswer] = useState<CommandAnswer | null>(null)
  const [busy, setBusy] = useState(false)
  // Words a send could not get to the Hobkin come back ahead of what is being typed, with why: at once, or when the
  // box is back after the user moved to another agent or screen while the send was out.
  useRefused(id, (back) => {
    setDraft((now) => draftWithTakenBack(now, back))
    setProblem(back.at(-1)!.why)
  })
  const name = hobkin?.title ?? 'the new Hobkin'
  const working = hobkin?.state === 'working'
  const text = draft.trim()
  const screenCaptures = useScreenCaptures((state) => screenCapturesOf(state, agent))
  const canDictate = local && connected && !busy && !unconfirmed && !audioBusy
  const canSend = !dictating && !audioBusy && connected && !busy && !unconfirmed && !(hobkin?.machine && working) && (text.length > 0 || audio.ready || images.attachments.length > 0 || screenCaptures.length > 0) && images.ready && text.length <= HOBKIN_MESSAGE_MAX
  const box = useRef<HTMLFormElement | null>(null)
  const input = useRef<HTMLTextAreaElement | null>(null)
  const recentBrief = useRecentBrief({
    id,
    home,
    hobkin,
    connected,
    active: present && !previewing && talkOpen(state),
    scope: box,
    inPane: pane !== null,
    onUnavailable: setSaid,
  })
  // A message that starts with a slash lists what Pi offers this Hobkin's own session, and /model its tier or model.
  const slash = usePageSlash({
    agentId: agent,
    agent: { hobkin: id },
    text: draft,
    setText: setDraft,
    open: !audioBusy && !audio.ready && !dictating && connected && talkOpen(state) && !hobkin?.machine,
    setProblem,
    setSaid,
    onSent: (words, sent) => onSent({ text: words, at: Date.now(), ...sent }),
    onShown: setAnswer,
    onRecap: recentBrief.recap,
  })
  useLayoutEffect(() => {
    const node=input.current
    if(!node)return
    const lens=slash.drive
    agentSlashLenses.set(node,lens)
    return () => { if(agentSlashLenses.get(node)===lens)agentSlashLenses.delete(node) }
  })
  // The keys and the button every message box shares, with this Hobkin's own commands behind them.
  const expectedWorker = hobkin?.machine ?? hobkin?.subagentMachine
  const talkAgent = useMemo<TalkAgent>(() => ({ kind: 'hobkin', id, expectedWorker }), [id, expectedWorker])
  const rows = useMemo(() => {
    const notes = sending ? [...sent, sending] : sent
    return waitingRows(notes.map((note) => ({ ...note, id: String(note.at), text: splitAudioNotes(note.text).text || (note.text ? 'Audio note' : imagesLine(note.images?.length ?? 0)), waiting: waitsForTurn(note, hobkin) })))
  }, [sent, sending, hobkin])
  const controls = useTalkControls(talkAgent, {
    canSend,
    escapeStopsTurn: !escapeReturnsToReview,
    empty: !audio.ready && !audioBusy && !text && images.attachments.length === 0 && screenCaptures.length === 0,
    queued: rows.length > 0,
    send: (words, queue) => void send(words, queue),
    setDraft,
    dropNotes: onTakenBack,
    setProblem,
  })

  if (!talkOpen(state)) {
    return <p className="shrink-0 px-[var(--page-gutter,10%)] pt-2 pb-6 text-center text-[13px] text-muted-foreground">This Hobkin has ended. Its conversation stays on disk.</p>
  }

  // Recover the original note by identity. Never submit another message to check whether one was saved.
  const retryConfirmation = async () => {
    if (!unconfirmed || !connected || busy) return
    setBusy(true)
    setProblem(null)
    try {
      const conversation = await runCommand('hobkin.read', { id })
      if (hostStore.getState().home !== home) return
      const matches = conversation.turns.flatMap(({ run, notes }) =>
        (notes ?? []).filter((note) => note.noteId === unconfirmed.noteId).map((note) => ({ run, note })))
      const found = matches.length === 1 ? matches[0] : undefined
      if (!found || found.note.queue !== unconfirmed.queue) {
        setProblem('Hobkin could not confirm that the message was saved.')
        return
      }
      if (!clearConfirmation(home, id, unconfirmed)) return
      onSent({ ...unconfirmed, run: found.run, started: false, receivedAt: found.note.receivedAt })
      setSaid('Message saved.')
    } catch {
      setProblem('Hobkin could not check the saved message. Try again when connected.')
    } finally {
      setBusy(false)
    }
  }

  // `words` are sent in place of the draft, which stays: Continue. `queue` is how they wait for the turn in flight; an
  // interrupting message starts a turn of its own, so it waits for none.
  const send = async (words?: string, queue?: TalkQueue) => {
    if (words === undefined ? !canSend : !connected || busy || unconfirmed) return
    const audioNow = audioNoteState(agent)
    if (audioNow.recording || audioNow.sending) return
    const text = (words ?? draft).trim()
    const withAudio = words === undefined && audioNow.ready
    if (withAudio && !local) return setProblem('Audio notes need a local conversation.')
    if (withAudio && text.startsWith('/')) return setProblem('Remove the recording before running a command.')
    if (hobkin?.machine && (working || images.attachments.length || text.startsWith('/'))) {
      return setProblem(working ? 'Wait for this worker to finish its turn.' : 'Worker conversations take text, without images or slash commands.')
    }
    setSaid(null)
    useAgentImages.getState().clearProblem(agent)
    // Pi's terminal opens pi-autoresearch's fullscreen dashboard for this, so the page opens every run of its own
    // dashboard instead of asking Pi, which would answer that it works only in a terminal (080-autoresearch).
    const panel = useAutoresearchPanel.getState()
    if (isDashboardCommand(text) && panel.showing[id]) {
      panel.open(id)
      if (words === undefined) setDraft('')
      return
    }
    // A command its session offers runs there, and a bare /model opens the choice of tier or model.
    if (!withAudio && !images.attachments.length && !screenCaptures.length && slash.sendCommand(text)) return
    // A /model or /effort line changes how the Hobkin works instead of being sent to it.
    const change = changeLine(text, !!hobkin && isLocalPiChat(hobkin))
    if (change) {
      if ('problem' in change) return setProblem(change.problem)
      setBusy(true)
      setProblem(null)
      const done = await sendChange({ hobkin: id }, change, { live: true, run: (name, args) => runCommand(name, args as never) })
      if (done.ok) {
        setDraft(now => now === draft ? '' : now)
        setSaid('effort' in change && change.effort === 'persistent' ? `${done.message} ${PERSISTENT_WARNING}` : done.message)
      }
      else {
        setProblem(done.why)
        setDraft((now) => now || text)
      }
      setBusy(false)
      return
    }
    // When Enter was pressed keys the message's row, on its way and once sent. The images go with the words, and the id
    // Hobkin's receipt names once the turn in flight reads them in.
    const at = Date.now()
    const noteId = crypto.randomUUID()
    const recording = withAudio ? takeAudioNote(agent) : undefined
    if (withAudio && !recording) return
    const attached = words === undefined ? useAgentImages.getState().take(agent) : []
    const pictures = attached.length ? { images: attached } : {}
    // The slices the user chose to comment on go first, as quotes, once (094-selection-comments).
    const quotes = words === undefined ? takeQuotes(agent) : []
    const captures = words === undefined ? takeScreenCaptures(agent) : []
    const captureIds = captures.map((capture) => capture.id)
    const quoted = withQuotes(quotes, text)
    let deliveredText = quoted
    let handedOff = false
    const waits = working && queue !== 'interrupt' ? (queue ?? 'steer') : undefined
    setBusy(true)
    setProblem(null)
    recentBrief.notifySent()
    onSending({ text: quoted || (recording ? 'Audio note' : '') || (captures.length ? 'See the attached screen capture.' : ''), at, ...pictures, ...(waits ? { queue: waits } : {}) })
    if (words === undefined) setDraft('')
    try {
      // When Enter was pressed goes with the words, for the timing of the turn, to a host that takes it.
      const handles = attached.flatMap(({ handle }) => (handle ? [handle] : []))
      const deliver = (message: string) => {
        deliveredText = message
        handedOff = true
        return controls.talk.say({
          text: message,
          noteId,
          images: handles,
          ...(captureIds.length ? { screenCaptures: captureIds } : {}),
          ...sentAtArg(hostStore.getState(), at),
          ...(queue ? { queue } : {}),
        })
      }
      const said = await (recording ? sendAudioMessage(recording.clips, quoted, deliver) : deliver(quoted))
      confirmSentScreenCaptures(captures)
      if (recording) confirmAudioNote(agent, recording)
      onSent({ text: deliveredText || (captures.length ? 'See the attached screen capture.' : ''), at, run: said.run, started: said.started, noteId, ...pictures, ...(waits && !said.started ? { queue: waits } : {}) })
      controls.giveBack(said.unsent)
    } catch (error) {
      if (handedOff && waits && error instanceof CommandError && error.mayHaveRun) {
        if (recording) confirmAudioNote(agent, recording)
        holdConfirmation(home, id, { text: deliveredText, at, noteId, ...pictures, queue: waits })
        return
      }
      // A refused send returns the words to the box, with why, the images to its tray and the quotes above
      // it. A box the user left while the send was out gets them when it is back.
      if (words === undefined) refuse(id, { text, why: message(error) })
      else setProblem(message(error))
      useAgentImages.getState().restore(agent, attached)
      restoreQuotes(agent, quotes)
      if (recording) restoreAudioNote(agent, recording)
      restoreScreenCaptures(agent, captures)
    } finally {
      onSending(null)
      setBusy(false)
    }
  }

  const label = working ? `Add to what ${name} is doing` : `Message ${name}`
  const placeholder = hobkin?.machine && working ? `Waiting for ${hobkin.machine.name} to finish…` : images.dropping ? 'Drop the image to attach it' : fresh && !working ? 'What should it do first?' : label

  return (
    <div className="shrink-0 px-[var(--page-gutter,10%)] pt-2 pb-2">
      {answer ? <CommandAnswerCard answer={answer} onClose={() => setAnswer(null)} /> : null}
      <QuotaWaitStrip conversation={id} />
      <QueuedRows owner={`durable:${id}`} rows={rows} className="pl-4" />
      {unconfirmed ? (
        <div className="px-3 pb-2 text-[12px] text-muted-foreground">
          <p role="status">Confirmation lost. This message may already be saved.</p>
          <p className="truncate">{splitAudioNotes(unconfirmed.text).text || (unconfirmed.text ? 'Audio note' : imagesLine(unconfirmed.images?.length ?? 0))}</p>
          <button type="button" className="mr-3 underline disabled:opacity-50" disabled={!connected || busy} onClick={() => void retryConfirmation()}>
            Retry confirmation
          </button>
          <button type="button" className="underline disabled:opacity-50" disabled={busy} onClick={() => {
            if (clearConfirmation(home, id, unconfirmed)) setProblem(null)
          }}>
            Dismiss without resending
          </button>
        </div>
      ) : null}
      {working ? <WorkingLine run={hobkin?.run ?? null} /> : null}
      <RecentBrief id={id} visibility={recentBrief.visibility} brief={recentBrief.brief} onDismiss={recentBrief.dismiss} />
      <form
        ref={box}
        // Words selected on this page are commented on here (094-selection-comments).
        data-quote-box={agent}
        className={cn(
          'relative rounded-[26px] border-[1.5px] bg-background py-2 pr-2 pl-3 shadow-panel transition-colors duration-[160ms] ease-[ease] focus-within:border-ring',
          images.dropping ? 'border-ring' : 'border-input',
        )}
        {...images.dropTarget}
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        <AgentSlashOver slash={slash} agentId={agent} box={box} input={input} />
        <DictationStatus target={agent} />
        <AudioNoteDraft target={agent} />
        <ScreenCaptureChips target={agent} />
        <QuoteChips target={agent} />
        <AttachmentTray attachments={images.attachments} onRemove={images.remove} />
        <div className="flex items-end gap-2">
          <span className="grid size-9 shrink-0 place-items-center">
            <AgentHood hue={hueOf(id)} size={26} mood={working ? 'working' : 'listening'} working={working} />
          </span>
          <textarea
            // macOS would offer its own corrections in a bubble over the field; the user writes as they mean.
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            // Which agent the box writes to, so the full prompt opened from it writes there too.
            data-agent-input={agent}
            data-dictation={canDictate ? agent : undefined}
            data-chat-draft-target={`durable:${id}`}
            data-chat-draft-writable={connected && talkOpen(state)}
            ref={input}
            {...slash.inputProps}
            value={draft}
            onChange={(event) => {
              recentBrief.dismiss()
              setDraft(event.target.value)
            }}
            onPaste={images.onPaste}
            onKeyDown={(event) => {
              // While the list of commands is open its keys come first, then the keys every message box shares.
              if (audio.recording && event.key === 'Escape') {
                audio.cancel()
                return event.preventDefault()
              }
              if ((dictating || audioBusy) && event.key === 'Enter' && !event.shiftKey) return event.preventDefault()
              if (slash.onKeyDown(event) || images.removeLast(event)) return
              if (controls.onKeyDown(event)) return event.preventDefault()
              if (event.key === 'Escape') {
                // Back onto the Hobkin in the list. Without the list, or with the split over it, the frame leaves the page.
                if (!split && focusAgentsDock()) event.preventDefault()
              } else if (event.key === 'ArrowUp' && !draft && !event.defaultPrevented) {
                if (focusNewestStep(event.currentTarget) || (!split && focusAgentsDock())) event.preventDefault()
              } else if (event.key === 'ArrowDown' && !draft && !event.defaultPrevented && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
                // Down from an empty box opens its agents' navigator, as in pi-extended-teams.
                if (openNavigator(agent)) event.preventDefault()
              }
            }}
            rows={1}
            maxLength={HOBKIN_MESSAGE_MAX}
            placeholder={placeholder}
            aria-label={label}
            // In the split the page is the chat's width, where a Hobkin's long name would wrap the placeholder out of sight.
            className={cn(
              'field-sizing-content max-h-40 min-h-9 min-w-0 flex-1 resize-none self-center bg-transparent pt-[9px] pb-[3px] text-[15px] leading-snug outline-none placeholder:text-muted-foreground',
              narrow && 'placeholder:truncate',
            )}
          />
          {showDictation && <DictationButton target={agent} disabled={!canDictate} onAudioNote={audio.toggle} className="size-9" />}
          <SendButton
            turnRunning={controls.working}
            canSend={canSend}
            stopping={controls.stopping}
            onStop={controls.stop}
            onSendKey={controls.runSendKey}
            sendLabel={working ? 'Send to the turn in flight' : 'Send'}
            stopLabel="Stop this turn"
            className="size-9"
          />
        </div>
      </form>
      {/* Its agents and what each is doing, under the box as pi-extended-teams draws them (SubagentActivity, 046). */}
      <SubagentActivity agentId={agent} owner={id} hue={hueOf(id)} name={name} />
      <div className="px-3 py-1 text-[11px] leading-4 empty:hidden">
        {text.length > HOBKIN_MESSAGE_MAX ? (
          <p role="alert" className="text-bad-fg">Your full draft is here. Split it into messages of at most {HOBKIN_MESSAGE_MAX.toLocaleString()} characters to send.</p>
        ) : problem || images.problem ? (
          <p role="alert" className="text-bad-fg">
            {problem ?? images.problem}
          </p>
        ) : controls.stopArmed ? (
          <p role="status" className="text-muted-foreground">
            <Kbd>esc</Kbd> again to stop, or <Kbd>⌃C</Kbd>
          </p>
        ) : said ? (
          <p role="status" className="text-muted-foreground">
            {said}
          </p>
        ) : controls.stopped && connected ? (
          // The turn the user stopped is the last thing above the box, so it goes on from here.
          <ContinueButton className="-my-1" onContinue={() => void send(CONTINUE_WORDS)} />
        ) : connected ? null : (
          <p className="text-muted-foreground">Hobkin is not connected, so nothing can be sent.</p>
        )}
      </div>
      {/* Control+Option+P here opens the full prompt on this box's message, sent as the box sends it. */}
      <AgentPromptEditor
        agent={agent}
        to={{
          name,
          face: <AgentHood hue={hueOf(id)} size={22} mood={working ? 'working' : 'listening'} working={working} />,
        }}
        text={draft}
        setText={setDraft}
        canSend={canSend}
        turnRunning={controls.working}
        send={(queue) => void send(undefined, queue)}
      />
    </div>
  )
}

/**
 * One durable Hobkin's page beside another screen, at the chat's place: the page a split draws (`040-canvas-board`),
 * for a Hobkin the agent screen did not open. A review shows its own agent so, on the left, while the review stays on
 * the right (086-review-rework). Its header, lines, conversation and talk box are the page's own, and it counts as on
 * screen while it shows, so the Hobkin is marked seen and kept ready.
 */
export function HobkinBeside({ id, voiceSeat }: { id: string; voiceSeat?: RefCallback<HTMLDivElement> }) {
  const notes = useSentNotes()
  return (
    <div className="relative flex h-full flex-col" style={{ '--page-gutter': pageGutter(true) } as CSSProperties}>
      <TurnStopAsk id={id} />
      <div ref={voiceSeat} className="relative min-h-0 flex-1">
        <Part id={id} split beside prepared={false} sent={notes.sent[id] ?? NO_NOTES} sending={notes.sending[id] ?? null} recall={notes.recall} />
      </div>
      <Talk
        id={id}
        split
        escapeReturnsToReview
        sent={notes.sent[id] ?? NO_NOTES}
        sending={notes.sending[id] ?? null}
        onSending={(note) => notes.sendingTo(id, note)}
        onSent={(note) => notes.add(id, note)}
        onTakenBack={(noteIds) => notes.drop(id, noteIds)}
      />
    </div>
  )
}

/**
 * One agent's page as a page of a grid (`091-agents-in-a-grid`): a durable Hobkin's or a run's header, lines,
 * conversation and talk box, for an agent the agent screen shows beside others. It counts as on screen while it shows,
 * and it draws again only for its own agent.
 */
export const AgentPane = memo(function AgentPane({ agent }: { agent: string }) {
  const split = useSplit() !== null
  const id = hobkinOfAgent(agent)
  if (id) return <HobkinPane id={id} split={split} />
  return (
    <>
      <StopAsk runId={agent} />
      <div className="relative min-h-0 flex-1">
        <RunPart agentId={agent} split={split} />
      </div>
      <RunTalk agentId={agent} split={split} />
    </>
  )
})

/** A durable Hobkin's page in a grid: the turns it drew last are drawn first, so the page left for the grid shows as it was. */
function HobkinPane({ id, split }: { id: string; split: boolean }) {
  const notes = useSentNotes()
  const present = useIsPresent()
  return (
    <>
      <TurnStopAsk id={id} />
      <div className="relative min-h-0 flex-1">
        <Part id={id} split={split} beside prepared sent={notes.sent[id] ?? NO_NOTES} sending={notes.sending[id] ?? null} recall={notes.recall} />
      </div>
      <Talk
        id={id}
        showDictation={present}
        split={split}
        sent={notes.sent[id] ?? NO_NOTES}
        sending={notes.sending[id] ?? null}
        onSending={(note) => notes.sendingTo(id, note)}
        onSent={(note) => notes.add(id, note)}
        onTakenBack={(noteIds) => notes.drop(id, noteIds)}
      />
    </>
  )
}
