import { appVersion } from '@/lib/build-version.ts'
import { inMacWindow, updater } from '@/lib/native.ts'
import { readUpdate } from './watch.ts'
import type { UpdateSourceState, UpdateWindowAction, UpdateWindowReceipt, UpdateWindowSource } from '#shared/protocol/ui-drive-update.ts'
import { hostStore, isLive, runCommand } from '@/lib/host/index.ts'
import type { SourceObservation } from '#shared/protocol/version.ts'

export interface UpdateWindowNotice {
  source: UpdateWindowSource
  version: string
  /** True only after the exact notice is visible in the live window. */
  open: () => Promise<boolean>
  /** Persists the existing version-bound 24-hour Later choice and returns its expiry; false means storage refused it. */
  later?: () => number | false
}

export interface UpdateSourceAgentAccess {
  /** Reads only the exact updater ID previously returned by a human-started `version.update`. */
  read: (id?: string) => UpdateSourceState['updaterAgent']
  /** Opens that exact row only if it remains live and is rendered in the window after navigation. */
  open: (id: string) => Promise<boolean>
}

export interface UpdateWindowDeps {
  source: UpdateWindowSource
  version: string
  status: () => Promise<string | null>
  notice: () => UpdateWindowNotice | null
  sourceState?: () => UpdateSourceState
  observeSource?: () => Promise<UpdateSourceState>
  openUpdaterAgent?: (id: string) => Promise<boolean> | boolean
  /** Presents the existing packaged ready notice, without restarting; false means it was not visible. */
  presentReady?: (version: string) => Promise<boolean>
  clearNotice?: () => void
}

let currentNotice: UpdateWindowNotice | null = null
let presentReadyNotice: ((version: string) => Promise<boolean>) | null = null
let sourceAgentAccess: UpdateSourceAgentAccess | null = null

/** The existing notice shown by UpdateNotice, never an updater action or a new agent. */
export function setUpdateWindowNotice(notice: UpdateWindowNotice | null): void {
  currentNotice = notice
}

/** Clears only the matching source/version toast, so an old dismissal cannot erase a replacement notice. */
export function clearUpdateWindowNotice(source: UpdateWindowSource, version?: string): void {
  if (currentNotice?.source === source && (version === undefined || currentNotice.version === version)) currentNotice = null
}

/** Installs the existing ready-notice presenter while the Mac window is mounted. */
export function setUpdateReadyPresenter(present: ((version: string) => Promise<boolean>) | null): void {
  presentReadyNotice = present
}

/** The window supplies a live-snapshot reader/open action; no host command is added for updater discovery. */
export function setSourceUpdaterAgentAccess(access: UpdateSourceAgentAccess | null): void {
  sourceAgentAccess = access
}

function safeVersion(value: string | null | undefined): string | null {
  return typeof value === 'string' && /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value) ? value : null
}

function safeProblem(problem: string | null, checked: boolean): string | null {
  if (!checked) return 'No previous source version lookup is available for this checkout; update status does not perform one.'
  if (problem === null) return null
  if (/not run from a git checkout/i.test(problem)) return 'Source lookup is unavailable outside a Git checkout.'
  if (/only a live hobkin looks/i.test(problem)) return 'Source lookup is unavailable in this runtime.'
  if (/names no version/i.test(problem)) return 'The source version lookup found no version.'
  return 'The source version lookup failed; details withheld.'
}

function safeInTheWay(reason: string | null): string | null {
  if (reason === null) return null
  if (/uncommitted changes/i.test(reason)) return 'This source copy has uncommitted changes.'
  if (/this copy is on .* not /i.test(reason)) return 'This source copy is on a different branch from its origin.'
  if (/has commits that .* on origin does not have/i.test(reason)) return 'This source copy has local commits not on its origin.'
  return 'The source copy may need attention before an update; details withheld.'
}

function unknownSourceState(version: string): UpdateSourceState {
  return {
    localState: 'unknown', localObservedAt: null, previousObservedAt: null,
    checkedAt: null,
    current: safeVersion(version),
    newest: null,
    available: null,
    cachedInTheWay: null,
    problem: safeProblem(null, false),
    updaterAgent: { id: null, state: 'unknown', run: null },
  }
}

function liveSourceState(version: string): UpdateSourceState {
  return { ...unknownSourceState(version), updaterAgent: sourceAgentAccess?.read() ?? { id: null, state: 'unknown', run: null } }
}

function seat() {
  const host = hostStore.getState()
  if (!isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected' || !host.home || !host.owner) return null
  return JSON.stringify([host.home, host.epoch, host.owner])
}

async function observeSource(version: string): Promise<UpdateSourceState> {
  const before = seat()
  if (!before) return unknownSourceState(version)
  let observation: SourceObservation
  try { observation = await runCommand('version.localState') } catch { return seat() === before ? liveSourceState(version) : unknownSourceState(version) }
  if (seat() !== before) return unknownSourceState(version)
  const cached = observation.previousVersion
  return {
    ...liveSourceState(version),
    localState: observation.localState,
    localObservedAt: observation.observedAt,
    previousObservedAt: observation.previousObservedAt,
    checkedAt: cached?.checkedAt ?? null,
    current: safeVersion(cached?.current) ?? safeVersion(version),
    newest: safeVersion(cached?.newest),
    available: cached && safeVersion(cached.newest) ? cached.available : null,
    cachedInTheWay: safeInTheWay(cached?.inTheWay ?? null),
    problem: safeProblem(cached?.problem ?? null, cached !== null),
  }
}

/** A small injectable driver keeps stale notices, unsupported shells, and handoffs easy to fixture. */
export function createUpdateWindowDriver(deps: UpdateWindowDeps) {
  let statusBusy = false
  const base = { source: deps.source, version: deps.version }
  const refusal = () => { throw Error('The update window no longer owns the live UI; no update action was performed.') }
  const state = (mayAct: () => boolean) => {
    if (!mayAct()) refusal()
  }

  async function readStatus(mayAct: () => boolean): Promise<Extract<UpdateWindowReceipt, { op: 'status' }>> {
    state(mayAct)
    if (deps.source === 'source') {
      const sourceState = await (deps.observeSource?.() ?? deps.sourceState?.() ?? unknownSourceState(deps.version))
      state(mayAct)
      const readiness = sourceState.updaterAgent.state === 'working' ? 'busy' : 'unsupported'
      return { op: 'status', ...base, readiness, readyVersion: null, sourceState }
    }
    if (statusBusy) return { op: 'status', ...base, readiness: 'busy', readyVersion: null, sourceState: null }

    statusBusy = true
    let readyVersion: string | null = null
    let unsupported = false
    try {
      try {
        const answer = await deps.status()
        const namedVersion = typeof answer === 'string' && answer.trim() ? safeVersion(answer.trim()) : null
        if (typeof answer === 'string' && answer.trim() && !namedVersion) unsupported = true
        else readyVersion = namedVersion
      } catch {
        unsupported = true
      }
      state(mayAct)
    } finally {
      statusBusy = false
    }
    return {
      op: 'status', ...base, sourceState: null,
      readiness: unsupported ? 'unsupported' : readyVersion ? 'ready' : 'not-ready',
      readyVersion,
    }
  }

  return async function drive(action: UpdateWindowAction, mayAct: () => boolean): Promise<UpdateWindowReceipt> {
    state(mayAct)
    if (action.op === 'status') return readStatus(mayAct)

    if (action.op === 'check') {
      return { op: 'check', ...base, result: 'human-handoff', performed: false,
        message: deps.source === 'source' && deps.notice()?.source === 'source'
          ? 'Not performed: no provider was contacted. The current source notice can be opened to use its Update action yourself.'
          : deps.source === 'packaged' && deps.notice()?.source === 'packaged'
            ? 'Not performed: no provider was contacted. A packaged ready notice is available; it is not a provider check.'
            : deps.source === 'packaged'
              ? 'Not performed: no provider was contacted. In a release build, use Settings › Privacy & System › Check for Updates.'
              : 'Not performed: no provider was contacted. No current update notice is known; Hobkin checks on its own schedule.' }
    }
    if (action.op === 'restart') {
      const status = await readStatus(mayAct)
      state(mayAct)
      const message = status.readiness === 'ready'
        ? `Not performed: native update ${status.readyVersion} is ready to restart into, but Hobkin was not restarted. Use hobkin open update to reveal the ready notice, then choose Restart yourself.`
        : status.readiness === 'not-ready'
          ? 'Not performed: the native updater has no version ready to restart into.'
          : status.readiness === 'busy'
            ? deps.source === 'source'
              ? `Not performed: the exact source updater agent ${status.sourceState?.updaterAgent.id ?? 'unknown'} is working; no native restart was attempted.`
              : 'Not performed: native update status is busy; no restart was attempted.'
            : deps.source === 'source'
              ? `Not performed: this is a source build. Updater-agent state is ${status.sourceState?.updaterAgent.state ?? 'unknown'}; no native restart was attempted.`
              : 'Not performed: native updater status is unsupported in this build; no restart was attempted.'
      return { op: 'restart', ...base, result: 'human-handoff', performed: false,
        readiness: status.readiness, readyVersion: status.readyVersion, sourceState: status.sourceState, message }
    }

    if (action.op === 'later') {
      const notice = deps.notice()
      if (deps.source !== 'source' || !notice || notice.source !== 'source' || notice.version !== action.version || !notice.later) {
        throw Error('Later refused: the requested version is not the exact current source update notice.')
      }
      state(mayAct)
      const until = notice.later()
      if (until === false) throw Error('Later refused: the current notice could not be safely kept for 24 hours in window storage.')
      if (deps.notice() === notice) deps.clearNotice?.()
      return { op: 'later', source: 'source', version: deps.version, result: 'later', noticeVersion: action.version, until }
    }

    const notice = deps.notice()
    if (deps.source === 'source') {
      const sourceState = deps.sourceState?.() ?? unknownSourceState(deps.version)
      const agent = sourceState.updaterAgent
      if (agent.id && (agent.state === 'working' || agent.state === 'waiting') && deps.openUpdaterAgent) {
        state(mayAct)
        const opened = await deps.openUpdaterAgent(agent.id)
        state(mayAct)
        if (opened) return { op: 'open', ...base, result: 'opened', target: 'agent', noticeVersion: null, agentId: agent.id, message: null }
      }
    }

    if (notice?.source === deps.source) {
      state(mayAct)
      const opened = await notice.open()
      state(mayAct)
      if (!opened || deps.notice() !== notice) throw Error('Open refused: the exact current update notice is not visible in the live window.')
      return { op: 'open', ...base, result: 'opened', target: 'notice', noticeVersion: notice.version, agentId: null, message: null }
    }

    if (deps.source === 'source') {
      const sourceState = deps.sourceState?.() ?? unknownSourceState(deps.version)
      const agent = sourceState.updaterAgent
      return { op: 'open', ...base, result: 'human-handoff', target: null, noticeVersion: null, agentId: null,
        message: agent.id && (agent.state === 'missing' || agent.state === 'unknown')
          ? `No exact current source notice is available. The previously known updater agent ${agent.id} is ${agent.state}; it was not opened and no new agent was started.`
          : 'No exact current source notice or live updater agent is available. No updater agent was started.' }
    }

    const status = await readStatus(mayAct)
    if (status.readiness === 'ready' && status.readyVersion) {
      state(mayAct)
      const show = deps.presentReady
      if (!show) throw Error('Open refused: no native ready-notice presenter is mounted in the live window.')
      const opened = await show(status.readyVersion)
      state(mayAct)
      if (!opened || deps.notice()?.source !== 'packaged' || deps.notice()?.version !== status.readyVersion) {
        throw Error('Open refused: the exact native ready notice is not visible in the live window.')
      }
      return { op: 'open', ...base, result: 'opened', target: 'notice', noticeVersion: status.readyVersion, agentId: null, message: null }
    }
    return { op: 'open', ...base, result: 'human-handoff', target: null, noticeVersion: null, agentId: null,
      message: status.readiness === 'busy'
        ? 'The native update status is busy. No update agent was started; try opening the exact notice again.'
        : status.readiness === 'unsupported'
          ? 'This packaged window does not offer the native updater status command. No update agent was started.'
          : 'No exact ready-to-restart notice is available. No update agent was started.' }
  }
}

const packaged = inMacWindow() && import.meta.env?.DEV !== true
const BUILD_VERSION = appVersion
const driveCurrent = createUpdateWindowDriver({
  source: packaged ? 'packaged' : 'source',
  version: BUILD_VERSION,
  status: async () => {
    const update = readUpdate(await updater.status())
    return update?.state === 'ready' ? update.version : null
  },
  notice: () => currentNotice,
  sourceState: () => liveSourceState(BUILD_VERSION),
  observeSource: () => observeSource(BUILD_VERSION),
  openUpdaterAgent: (id) => sourceAgentAccess?.open(id) ?? false,
  presentReady: (version) => presentReadyNotice?.(version) ?? Promise.resolve(false),
  clearNotice: () => { currentNotice = null },
})

/** Drives local status, an exact current notice/agent, version-bound Later, or an explicit no-effect handoff. */
export function driveUpdate(action: UpdateWindowAction, mayAct: () => boolean): Promise<UpdateWindowReceipt> {
  return driveCurrent(action, mayAct)
}
