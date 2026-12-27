import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { navigationGuide } from '@/app/key-list.ts'
import { useView } from '@/app/view-store.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { CommandError } from '@/lib/host/connection.ts'
import { screenStore } from '@/lib/host/screen.ts'
import { isLive, sentAtArg } from '@/lib/host/state.ts'
import type { SlashCommand } from '#shared/protocol/slash.ts'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { executionKey, executionTargets, type ExecutionControl } from '../work/actions.ts'
import { runExecution, useExecution } from '../work/store.ts'
import { useReportReply, withRoutineReference } from '@/features/reports/reply.ts'
import { restoreQuotes, takeQuotes, withQuotes } from '@/features/selection/quotes.ts'
import { audioNoteState, confirmAudioNote, restoreAudioNote, takeAudioNote } from '@/features/voice/audio-note-state.ts'
import { sendAudioMessage } from '@/features/voice/audio-message.ts'
import { confirmSentScreenCaptures, restoreScreenCaptures, screenCapturesOf, takeScreenCaptures, useScreenCaptures } from '@/features/voice/screen-capture.ts'
import { timeOf } from './conversation.ts'
import { draftReducer, emptyDraft, storedDraft, type DraftAction, type DraftState } from './draft.ts'
import { attachImages, forgetPreviews as forget, releaseImages } from './image-uploads.ts'
import { emptyOutbox, settleOutbox, settleStored, type Outbox, type OutboxEntry } from './outbox.ts'
import { transientLine } from './transient-line.ts'
import { closedSlash, slashCommandIn, slashKey, slashTyped, type SlashKey, type SlashState } from './slash.ts'
import { shownTurn } from './stop-turn.ts'
import { firstWord } from './use-first-word.ts'
import { chatLoginBlock, chatLoginIn, recoverableChatFailure } from './chat-login.ts'

/** What a message sent during a turn does to it, as Pi's keys have it: Alt+Enter follows it up, Control+Enter interrupts it. Enter steers. */
export type SendDuring = 'follow-up' | 'interrupt'

type Delivery = boolean | 'unknown'

interface ChatState {
  draft: DraftState
  /** What the user sent that the stored conversation does not show yet. */
  outbox: Outbox
  /** Why the last send, stop, attachment or command did not go through. */
  problem: string | null
  /** What the last command said, in one line. */
  said: string | null
  /** Text shown in the conversation for the user only, such as the help. hobkin's agent never sees it, and it goes with the window. */
  local: readonly ChatMessage[]
  /** The slash commands the input can run, with how often each was run. */
  commands: readonly SlashCommand[]
  commandSeat: {home:string|null;epoch:number}|null
  /** Where the list of commands stands while a message starts with a slash. */
  slash: SlashState

  change: (action: DraftAction) => void
  /** Sends the draft with its images, or runs it when it is a command. Nothing happens while it is empty or an image is still on its way to hobkin. */
  send: {
    (): Promise<boolean>
    /** Sends plain text without borrowing the current draft or report reply. True only after host acceptance. */
    (text: string): Promise<boolean>
  }
  /**
   * Sends the draft as `send()` does, saying what it does to a running turn: waits as a follow-up until the turn would end, or
   * interrupts it and starts its own, with what the stopped turn never read put back in the input. With no turn running it just sends.
   */
  sendDuring: (during: SendDuring) => Promise<boolean>
  /** A caller considering a retry must distinguish refusal from a lost acknowledgement. */
  sendPlain: (text: string) => Promise<Delivery>
  stop: (mode?: 'stop' | 'force', target?: ExecutionControl) => void
  /** Pi's Alt+Up: what waits for the running turn comes back into the input, ahead of what is being typed, and the turn goes on. */
  dequeue: () => void
  /** Goes on with the turn the user stopped. Pi cannot resume a stopped run, so hobkin sends Continue as the user's message. */
  continueTurn: () => void
  /** Attaches images to the draft: pasted, dropped or picked. Each one hobkin would refuse is turned away with the reason. */
  attach: (files: readonly File[]) => void
  detach: (id: string) => void
  /** Asks the host which commands there are. The counts in the answer order the list. */
  loadCommands: () => void
  /** A key pressed while the list of commands is open. False when the key is not the list's. */
  slashKey: (key: SlashKey) => boolean
  /** Moves the list's selection, as the pointer does. */
  reachCommand: (index: number) => void
  runCommand: (name: string, args: string) => void
  /** A single login request is being handed to the host; its sign-in state owns the rest. */
  loginPending: boolean
  recoverLogin: (target: LoginTarget) => void
  /** Pauses or resumes the time the problem line has left, while it is being read. */
  readProblem: (reading: boolean) => void
}

let sends = 0
let notes = 0
const recovered = new Set<string>()
// A problem is not kept: it goes by itself, and never reaches the conversation or its history.
const problemLine = transientLine(() => useChat.setState({ problem: null }))
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

type LoginTarget = { failure: string; home: string | null; epoch: number }

/** A stale recovery click cannot start a login for a different failure or home. */
function runChatLogin(action: { args: string; clearText?: string } | LoginTarget): void {
  const seat = hostStore.getState()
  const chat = useChat.getState()
  if ('failure' in action && (action.home !== seat.home || action.epoch !== seat.epoch || recoverableChatFailure(seat)?.id !== action.failure)) return
  const block = chatLoginBlock(seat, chat.loginPending)
  if (block) {
    useChat.setState({ problem: block, said: null })
    return
  }

  useChat.setState({ loginPending: true, problem: null, said: null })
  const request = 'failure' in action
    ? runCommand('signin.recover', { failure: action.failure })
    : runCommand('slash.run', { name: '/login', ...(action.args ? { args: action.args } : {}) })
  void request.then(
    () => {
      const now = hostStore.getState()
      const sameSeat = now.home === seat.home && now.epoch === seat.epoch
      // Only an accepted command clears its own text; keep anything the user has started since.
      useChat.setState(({ draft }) => ({
        loginPending: false,
        ...(sameSeat && 'clearText' in action && action.clearText === draft.text ? { draft: draftReducer(draft, { type: 'typed', text: '' }), slash: closedSlash } : {}),
      }))
    },
    (error) => {
      const now = hostStore.getState()
      const problem = now.home === seat.home && now.epoch === seat.epoch ? `Sign-in could not start: ${reason(error)}` : null
      useChat.setState({ loginPending: false, ...(problem ? { problem } : {}) })
    },
  )
}
// The outbox settles against the conversation the screen shows, so a sent row and its stored copy swap in one draw.
// Whether a turn ended without a message is read only from a state the screen takes after hobkin took it.
const settled = (outbox: Outbox) => {
  const shown = screenStore.getState()
  return settleOutbox(outbox, shown.messages, shown.snapshot.busy === true)
}
const retainsAttachment = (draft: DraftState, id: string) =>
  draft.attachments.some((attachment) => attachment.id === id) ||
  draft.kept.some((entry) => entry.attachments.some((attachment) => attachment.id === id))

/** Whether the draft can go: it has words, a recording, an image, or a screen capture, and hobkin holds every image. */
export const canSendDraft = ({ text, attachments, hasScreenCapture = false, hasAudio = false }: Pick<DraftState, 'text' | 'attachments'> & { hasScreenCapture?: boolean; hasAudio?: boolean }): boolean =>
  (text.trim().length > 0 || attachments.length > 0 || hasScreenCapture || hasAudio) && attachments.every(({ handle }) => handle !== undefined)

/**
 * Sends the draft, or plain `message` without touching the draft, as the chat store's `send` and `sendDuring` do. During a turn it
 * waits for that turn above the input (`queue`) until the model reads it, unless it interrupts the turn.
 */
async function sendWith(message: string | undefined, during: SendDuring | undefined): Promise<Delivery> {
  // Settings can send a plain request without consuming the user's draft, images or report reply.
  const plain = typeof message === 'string'
  const { text, attachments } = plain ? { text: message, attachments: [] } : useChat.getState().draft
  const audio = plain ? null : audioNoteState('main')
  if (audio?.recording || audio?.sending) return false
  if (audio?.ready && text.trimStart().startsWith('/')) {
    useChat.setState({ problem: 'Remove the recording before running a command.' })
    return false
  }
  const login = plain ? null : chatLoginIn(text)
  if (login) {
    if ('problem' in login) useChat.setState({ problem: login.problem, said: null })
    else runChatLogin({ args: login.args, clearText: text })
    return false
  }
  const pendingCaptures = plain ? [] : screenCapturesOf(useScreenCaptures.getState(), 'main')
  if (!canSendDraft({ text, attachments, hasScreenCapture: pendingCaptures.length > 0, hasAudio: audio?.ready })) return false

  // A command written out with what follows it, such as "/feedback the list flickers", runs as that command.
  const command = plain || attachments.length || pendingCaptures.length ? null : slashCommandIn(text.trim(), useChat.getState().commands)
  if (command) {
    useChat.getState().change({ type: 'sent' })
    useChat.getState().runCommand(command.name, command.args)
    return false
  }

  const recording = audio?.ready ? takeAudioNote('main') : undefined
  if (audio?.ready && !recording) return false
  const words = text.trim()
  const images = attachments.map(({ handle }) => handle as string)
  // The report the message is about goes with it, once, as in the terminal app.
  const report = plain ? null : useReportReply.getState().report
  if (report) useReportReply.getState().clear()
  // The slices the user chose to comment on go first, as quotes, once (094-selection-comments).
  const quotes = plain ? [] : takeQuotes('main')
  const captures = plain ? [] : takeScreenCaptures('main')
  const captureIds = captures.map((capture) => capture.id)
  const captureFrames = captures.reduce((total, capture) => total + capture.frameCount, 0)
  const quoted = withQuotes(quotes, words)
  // A routine goes as a line before the words, since hobkin's `about` only knows reports. The chat shows it as "About ...".
  const routine = report?.kind === 'routine' && report.file
  const sentText = routine && quoted ? withRoutineReference(report, quoted) : quoted
  // An action item goes whole, as the host has no item to look up: hobkin gets it the way it gets a report.
  const item = report?.kind === 'item' ? { id: report.id, title: report.title, body: report.body ?? '' } : null
  const about = item ? `Action item: ${item.title}` : report && !routine ? report.title : null
  // Sent during a turn, it waits for that turn from the moment it is sent, unless it interrupts the turn to start its own.
  const waitsAs = during === 'interrupt' ? undefined : (during ?? 'steer')
  const queueFor = (turnRunning: boolean) => (turnRunning ? waitsAs : undefined)
  const entry: OutboxEntry = {
    id: ++sends,
    text: sentText || (recording ? 'Audio note' : ''),
    images: images.length,
    ...(captureFrames > 0 ? { screenCaptureFrames: captureFrames } : {}),
    at: Date.now(),
    accepted: false,
    ...(about ? { about } : {}),
    queue: queueFor(shownTurn(hostStore.getState()) !== null),
  }
  const waitedBefore = useChat.getState().outbox.entries.filter((sent) => sent.queue).map((sent) => sent.id)
  useChat.setState(({ draft, outbox }) => ({ draft: plain ? draft : draftReducer(draft, { type: 'sent' }), outbox: { ...outbox, entries: [...outbox.entries, entry] }, problem: null, said: null }))
  const attached = item ? { item } : report && !routine ? { report: report.id } : {}
  // When the user sent it goes along, to a host that takes it, and the reply's first words are timed from then.
  const measure = firstWord.sent(entry.at, hostStore.getState())
  const args = {
    ...(sentText ? { text: sentText } : {}),
    ...(images.length ? { images } : {}),
    ...(captureIds.length ? { screenCaptures: captureIds } : {}),
    ...attached,
    ...(during ? { during } : {}),
    ...sentAtArg(hostStore.getState(), entry.at),
  }
  let deliveredText = sentText
  const delivery = recording
    ? sendAudioMessage(recording.clips, sentText, text => {
        deliveredText = text
        return runCommand('conversation.send', { ...args, text })
      })
    : runCommand('conversation.send', args)
  return delivery.then(
    (said) => {
      if (recording) confirmAudioNote('main', recording)
      firstWord.accepted(measure, said)
      forget(attachments)
      confirmSentScreenCaptures(captures)
      // hobkin took it. It stays on screen, without the queued mark, until the stored conversation shows it. The
      // screen may still show hobkin idle from before it took it, so only a stored copy takes the row away here.
      // Whether it waits for a turn is now hobkin's word: one that started its own turn joins the conversation.
      const accepted: OutboxEntry = { ...entry, text: deliveredText, accepted: true, queue: queueFor(said.queued) }
      const taken = (outbox: Outbox) => ({ ...outbox, entries: outbox.entries.map((sent) => (sent.id === entry.id ? accepted : sent)) })
      useChat.setState(({ outbox }) => ({ outbox: settleStored(taken(outbox), screenStore.getState().messages) }))
      // What the turn it interrupted never read goes back into the input, as a stop gives it back.
      if (said.unsent?.length) returnUnsent(said.unsent, waitedBefore)
      return true
    },
    (error) => {
      if (recording) restoreAudioNote('main', recording)
      const uncertain = error instanceof CommandError && error.mayHaveRun
      firstWord.refused(measure)
      // A message that did not go takes its report back, unless another one was chosen meanwhile, and its quotes.
      if (report && !useReportReply.getState().report) useReportReply.getState().attach(report)
      restoreQuotes('main', quotes)
      restoreScreenCaptures('main', captures)
      useChat.setState(({ draft, outbox }) => ({
        outbox: { ...outbox, entries: outbox.entries.filter((sent) => sent.id !== entry.id) },
        draft: plain ? draft : draftReducer(draft, { type: 'restored', text, attachments }),
        problem: uncertain ? 'Delivery unconfirmed. Check the conversation before sending again.' : `Not sent: ${reason(error)}`,
      }))
      return uncertain ? 'unknown' : false
    },
  )
}

/** What hobkin gives back that the model never read goes into the input ahead of what is being typed, and its rows among `waited` go. */
function returnUnsent(unsent: readonly string[], waited: readonly number[]) {
  useChat.setState(({ draft, outbox }) => ({
    draft: draftReducer(draft, { type: 'stopped', unsent }),
    outbox: { ...outbox, entries: outbox.entries.filter((sent) => !waited.includes(sent.id) || !unsent.includes(sent.text)) },
  }))
}

/** The message being written and what was sent but is not in the conversation yet. Sending, stopping, attaching and commands go through the host. */
export const useChat = create<ChatState>()(
  persist(
    (set, get) => ({
      draft: emptyDraft,
      outbox: emptyOutbox,
      problem: null,
      said: null,
      local: [],
      commands: [],
      commandSeat: null,
      slash: closedSlash,
      loginPending: false,
      recoverLogin: runChatLogin,

      change: (action) => {
        const discarded = action.type === 'leave-discarded' ? get().draft.attachments : []
        set(({ draft, slash }) => {
          const next = draftReducer(draft, action)
          // New text opens the list again if Escape had closed it, with the keyboard back on the best match.
          return { draft: next, problem: null, said: null, slash: next.text === draft.text ? slash : slashTyped(slash, next.text) }
        })
        forget(discarded)
        releaseImages(discarded)
      },

      send: async (message?: string) => (await sendWith(message, undefined)) === true,
      sendPlain: (text) => sendWith(text, undefined),
      sendDuring: async (during) => (await sendWith(undefined, during)) === true,

      dequeue: () => {
        const waited = get().outbox.entries.filter((sent) => sent.queue).map((sent) => sent.id)
        runCommand('conversation.dequeue').then(
          ({ unsent }) => (unsent.length ? returnUnsent(unsent, waited) : undefined),
          (error) => set({ problem: `Not taken back: ${reason(error)}` }),
        )
      },

      continueTurn: () => {
        set({ problem: null, said: null })
        runCommand('conversation.continue', sentAtArg(hostStore.getState(), Date.now())).catch((error) => set({ problem: `Not continued: ${reason(error)}` }))
      },

      stop: (mode = 'stop', captured) => {
        const target = captured ?? executionTargets(hostStore.getState()).find(target => target.kind === 'main' && target.canStop)
        if (!target || target.kind !== 'main') { set({ problem: 'Not stopped: No live conversation control.' }); return }

        const source = hostStore.getState().epoch
        const queued = new Set(get().outbox.entries.map(entry => entry.id))
        void runExecution(target, mode).then(receipt => {
          const now = hostStore.getState()
          if (
            !receipt ||
            now.link !== 'open' ||
            now.owner?.state !== 'live' ||
            now.epoch !== source ||
            now.home !== target.home ||
            now.snapshot.stopControls?.home !== target.home ||
            now.snapshot.stopControls.epoch !== target.epoch
          ) return

          const recovery = receipt.queueRecovery
          const key = executionKey(target)
          if (recovery.status !== 'confirmed' || recovery.alreadyReturned || recovered.has(key)) return

          recovered.add(key)
          const { unsent } = recovery
          if (!unsent.length) return

          set(({ draft, outbox }) => ({
            draft: draftReducer(draft, { type: 'stopped', unsent }),
            outbox: {
              ...outbox,
              entries: outbox.entries.filter(
                sent => !queued.has(sent.id) || !unsent.includes(sent.text),
              ),
            },
          }))
        }, error => {
          const now = hostStore.getState()
          if (now.link === 'open' && now.epoch === source && now.home === target.home && now.snapshot.stopControls?.epoch === target.epoch && useExecution.getState().results[executionKey(target)]?.text === reason(error)) set({ problem: `Not stopped: ${reason(error)}` })
        })
      },

      attach: (files) =>
        attachImages(files, {
          count: () => get().draft.attachments.length,
          holds: (id) => retainsAttachment(get().draft, id),
          add: (attachment) => get().change({ type: 'attached', attachment }),
          uploaded: (id, handle) => set(({ draft }) => ({ draft: draftReducer(draft, { type: 'uploaded', id, handle }) })),
          lost: (id, why) => set(({ draft }) => ({ draft: draftReducer(draft, { type: 'detached', id }), problem: why })),
          refused: (why) => set({ problem: why }),
        }),

      detach: (id) => {
        const attachment = get().draft.attachments.find((attached) => attached.id === id)
        if (!attachment) return
        forget([attachment])
        get().change({ type: 'detached', id })
        releaseImages([attachment])
      },

      loadCommands: () => {
        const seat = hostStore.getState()
        set({ commands: [], commandSeat: null })
        runCommand('slash.list').then(
          ({ commands }) => {
            const current = hostStore.getState()
            if (isLive(current) && current.home === seat.home && current.epoch === seat.epoch) set({ commands, commandSeat:{home:current.home,epoch:current.epoch} })
          },
          // Without the list a slash is just the start of a message, which is what happens before hobkin is open.
          () => {},
        )
      },

      slashKey: (key) => {
        const { draft, commands, slash } = get()
        const result = slashKey({ text: draft.text, commands, state: slash }, key)
        if (!result) return false
        if (result.run?.name === '/login') {
          runChatLogin({ args: '', clearText: draft.text })
          return true
        }

        set(({ draft: now }) => ({
          slash: result.state,
          ...(result.text === undefined ? {} : { draft: draftReducer(now, { type: 'typed', text: result.text }), problem: null, said: null }),
        }))
        if (result.run) get().runCommand(result.run.name, result.run.args)
        return true
      },

      readProblem: (reading) => (reading ? problemLine.hold() : problemLine.release()),

      reachCommand: (index) => set(({ slash }) => (slash.selected === index ? {} : { slash: { ...slash, selected: index } })),

      runCommand: (name, args) => {
        if (name === '/login') {
          const login = chatLoginIn(`${name} ${args}`)
          if (login && 'args' in login) runChatLogin(login)
          else if (login) set({ problem: login.problem, said: null })
          return
        }
        set({ problem: null, said: null })
        // The walkthrough is built here from the list of keys: no host and no model.
        // Work is a screen of this app: it opens here, and the host only counts the run.
        if (name === '/work') useView.getState().openScreen('work')
        if (name === '/navigate') {
          set(({ local }) => ({ local: [...local, { id: `local:note:${++notes}`, role: 'assistant', content: navigationGuide(), at: Date.now() }] }))
          return
        }
        runCommand('slash.run', { name, ...(args ? { args } : {}) }).then(
          ({ said, shown }) => {
            set(({ local }) => ({
              said: said ?? null,
              local:
                name === '/clear'
                  ? []
                  : shown
                    ? [...local, { id: `local:note:${++notes}`, role: 'assistant', content: shown, at: Date.now() }]
                    : local,
            }))
            // Its count went up, which can change the order of the list.
            get().loadCommands()
          },
          (error) => set({ problem: reason(error) }),
        )
      },
    }),
    {
      name: 'hobkin-client-chat',
      version: 1,
      // Only the words survive a reload, kept drafts' included. Attachments are files hobkin holds for this session.
      partialize: ({ draft }) => ({ draft: storedDraft(draft) }),
      merge: (saved, current) => ({ ...current, draft: { ...emptyDraft, ...(saved as { draft?: Partial<DraftState> } | undefined)?.draft } }),
    },
  ),
)

useChat.subscribe((state, before) => {
  if (state.problem === before.problem) return
  if (state.problem) problemLine.show()
  else problemLine.clear()
})

// The outbox follows the stored conversation as the screen shows it, whoever changes it: a sent message leaves the
// outbox in the same draw that shows its stored copy, so the copy takes its row without rising in again.
const stopSettling = screenStore.subscribe(() => {
  const { outbox } = useChat.getState()
  const next = settled(outbox)
  if (next !== outbox) useChat.setState({ outbox: next })
})
import.meta.hot?.dispose(stopSettling)

// What hobkin kept of the words its model never read before it closed or crashed goes into the input once hobkin is open, each once.
const stopReturning = hostStore.subscribe((state, before) => {
  const words = state.snapshot.unread
  if (!isLive(state) || !Array.isArray(words) || (words === before.snapshot.unread && isLive(before))) return
  const { draft } = useChat.getState()
  const next = draftReducer(draft, { type: 'returned', words })
  if (next !== draft) useChat.setState({ draft: next })
})
import.meta.hot?.dispose(stopReturning)

// The commands are asked for each time hobkin opens.
let wasLive = false
const stopCommands = hostStore.subscribe((state, before) => {
  const live = isLive(state)
  if (live && (!wasLive || state.home !== before.home || state.epoch !== before.epoch)) useChat.getState().loadCommands()
  wasLive = live
})
import.meta.hot?.dispose(stopCommands)

// A `/clear` (here or from another window) hides older client-only notices too.
const stopLocalClear = hostStore.subscribe((state, before) => {
  const clearedAt = state.snapshot.chatClearedAt
  if (typeof clearedAt !== 'number' || clearedAt === before.snapshot.chatClearedAt) return
  const { local } = useChat.getState()
  if (!local.length) return
  const kept = local.filter((entry) => {
    const at = timeOf(entry.at)
    return at !== null && at > clearedAt
  })
  if (kept.length !== local.length) useChat.setState({ local: kept })
})
import.meta.hot?.dispose(stopLocalClear)
