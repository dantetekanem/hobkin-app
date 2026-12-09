import { isAutoresearchDetail } from 'hobkin/src/cli/autoresearch-window-contract.mjs'
import { autoresearchScope, eligibleAutoresearch } from '#shared/protocol/autoresearch.ts'
import { readMountedAutoresearch } from '@/features/autoresearch/operator-dashboard.ts'
import type { UiDriveObservation } from './ui-drive.ts'
import { resolveAgentOpenTarget } from './agent-open-target.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useNavigator, openNavigator } from '@/features/teams/use-activity.ts'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import { useBlocks } from '@/features/agent-activity/blocks.ts'
import { holdMountedReading } from '@/features/agent-activity/use-follow.ts'
import { seekMountedWhole } from '@/features/agent-activity/newest.ts'
import { seekMountedActivity } from '@/features/agent-activity/windowed-list.tsx'
import type { AgentDetailSelection } from '#shared/protocol/ui-drive.ts'

const current = () => { const host = hostStore.getState(); return isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' ? host : null }
const by = (root: ParentNode, selector: string, match: (node: HTMLElement) => boolean) => [...root.querySelectorAll<HTMLElement>(selector)].filter(match)

/** Only exact retained activity and a mounted native row. No text, selector, generic click, or new session. */
export function agentActivityLanding(page: Document, drawn: (node: Element | null | undefined) => node is HTMLElement, handle: string, detail: AgentDetailSelection, reachable: (node: HTMLElement) => boolean = () => true) {
  const host = current(), to = host && resolveAgentOpenTarget(host.snapshot, handle)
  if (!host || !to) return
  const agent = to.id ?? '#main'
  const durable = handle.startsWith('durable:') ? host.snapshot.hobkins?.find(row => `durable:${row.id}` === handle) : undefined
  const experiment = isAutoresearchDetail(detail)
  if (experiment && (!durable || !eligibleAutoresearch(durable))) return
  const scope = durable && autoresearchScope(durable)
  const currentRun = durable ? `hobkin:${durable.id}:${durable.turns}` : agent
  const saved = ['saved-step','saved-open','entry-detail','entry-more'].includes(detail.kind)
  const split = saved && detail.id.startsWith(`${currentRun}/`) ? [detail.id, currentRun, detail.id.slice(currentRun.length + 1)] : saved && durable ? /^(hobkin:[a-f0-9]{8}:[1-9]\d*)\/(.+)$/.exec(detail.id) : null
  const run = split ? split[1]! : currentRun
  const entryId = split ? split[2]! : detail.id
  if (run !== currentRun && (!durable || !run.startsWith(`hobkin:${durable.id}:`) || !/^[1-9]\d*$/.test(run.slice(`hobkin:${durable.id}:`.length)) || Number(run.split(':').at(-1)) > durable.turns)) return
  const feed = agent === '#main' ? host.snapshot.mainActivity : (host.snapshot.jobActivity as Record<string, readonly ActivityEntry[]> | undefined)?.[run]
  if (detail.kind.startsWith('step') && (!Array.isArray(feed) || feed.filter(row => row.id === detail.id).length !== 1)) return
  let row: HTMLElement | undefined, acted = false, sought = false
  let earlierBefore: string | undefined
  let firstSeek = false, blockTurn: number | undefined
  const opened = new Set<HTMLElement>()
  let more: { card: HTMLElement; left: string | undefined; whole: boolean } | undefined
  return (obs: UiDriveObservation) => {
    const latest = current(), target = latest && resolveAgentOpenTarget(latest.snapshot, handle)
    if (!latest || latest.epoch !== host.epoch || latest.home !== host.home || latest.owner !== host.owner || target?.screen !== to.screen || target.id !== to.id || obs.screen !== to.screen || !obs.visible || obs.surface) return false
    if (durable && !latest.snapshot.hobkins?.some(item => item.id === durable.id && item.createdAt === durable.createdAt && item.turns === durable.turns && item.run === durable.run)) return false
    const active = page.querySelector<HTMLElement>('[data-active-canvas-screen]')
    if (!active || active.dataset.activeCanvasScreen !== (to.screen === 'mind' ? 'mind' : `agent:${agent}`)) return false
    if (experiment && durable && scope) {
      const matches = latest.snapshot.hobkins?.filter(item => item.id === durable.id) ?? []
      if (matches.length !== 1 || !eligibleAutoresearch(matches[0]!) || autoresearchScope(matches[0]!) !== scope || obs.overlay || obs.overlayStack?.length || !obs.owner) return false
      const receipt = readMountedAutoresearch(page, durable.id, scope)
      if (!receipt) return false
      if (detail.kind === 'autoresearch-dashboard') return true
      if (detail.kind === 'autoresearch-resume') {
        if (matches[0]!.state !== 'waiting' || receipt.phase !== 'paused' || !receipt.nativeVisible) return false
        const buttons = by(active, '[data-autoresearch-resume]', node => drawn(node) && reachable(node) && !node.matches(':disabled'))
        if (buttons.length !== 1) return false
        if (!acted) { buttons[0]!.focus({ preventScroll: true }); acted = true }
        return page.activeElement === buttons[0]
      }
      if (!receipt.nativeVisible || receipt.showing === 'none') return false
      const wanted = detail.kind === 'autoresearch-all' ? 'all' : 'recent'
      const buttons = by(active, '[data-autoresearch-toggle]', node => drawn(node) && reachable(node))
      if (buttons.length !== 1) return false
      if (receipt.showing === wanted && buttons[0]!.getAttribute('aria-expanded') === String(wanted === 'all')) return true
      if (!acted) { buttons[0]!.click(); acted = true }
      return false
    }
    const transcript = () => {
      const found = by(active, '[data-agent-transcript]', node => drawn(node))
      return found.length === 1 ? found[0] : undefined
    }
    if (['skills','schedules','expand-all','collapse-all'].includes(detail.kind)) {
      if (detail.id !== 'transcript' || obs.overlay || obs.overlayStack?.length || !obs.owner) return false
      if (detail.kind === 'schedules') {
        const folds = by(active,'[data-schedule-line] button[data-agent-fold="schedules"]', node => drawn(node))
        if (folds.length !== 1 || !reachable(folds[0]!)) return false
        const fold = folds[0]!
        if (!acted && fold.getAttribute('aria-expanded') !== 'true') { fold.click(); acted = true; return false }
        const region = fold.getAttribute('aria-controls')
        return fold.getAttribute('aria-expanded') === 'true' && !!region && drawn(page.getElementById(region))
      }
      if (detail.kind === 'skills') {
        const triggers = by(active, '[data-agent-skills]', node => drawn(node))
        if (triggers.length !== 1 || !reachable(triggers[0]!)) return false
        const trigger = triggers[0]!
        if (!acted) { trigger.focus({preventScroll:true}); acted = true }
        const described = trigger.getAttribute('aria-describedby')
        const tooltip = described && page.getElementById(described)
        return page.activeElement === trigger && !!tooltip && drawn(tooltip) && by(tooltip,'[data-agent-skills-list]',node => drawn(node)).length === 1
      }
      const list = transcript()
      if (!list) return false
      const all = useBlocks.getState(), wanted = detail.kind === 'expand-all'
      const visible = by(list,'[data-step-key][data-step-block-turn]',node => drawn(node))
      if (!visible.length) return false
      if (!acted) { blockTurn = all.turn + 1; all.setAll(wanted); acted = true; return false }
      return all.open === wanted && all.turn === blockTurn && visible.length > 0 && visible.every(node => node.dataset.stepBlockTurn === String(blockTurn))
    }
    if (detail.kind === 'newest' || detail.kind === 'earlier') {
      if (detail.id !== 'transcript' || obs.overlay || obs.overlayStack?.length || !obs.owner) return false
      const list = transcript()
      if (!list) return false
      if (detail.kind === 'newest') {
        if (list.dataset.agentFollowing === 'true' && list.scrollHeight - list.scrollTop - list.clientHeight <= 48) return true
        const buttons = by(list, 'button[data-agent-newest]', node => drawn(node))
        if (!acted && buttons.length === 1 && reachable(buttons[0]!)) { buttons[0]!.click(); acted = true }
        return false
      }
      const possible = by(list, 'li[data-agent-earlier] button[data-step-toggle]', node => !node.closest('[hidden]'))
      const held = possible.filter(node => node.closest('li')?.dataset.agentEarlier === 'held')
      const earlier = held.length ? held : possible
      // For whole pages this is the actual read-more row; compare native drawn entry identities, not content.
      const first = () => by(list, '[data-step-key][data-step-run]', node => Boolean(node.dataset.stepRun))[0]?.dataset.stepEntries ?? ''
      if (acted) return firstSeek ? list.dataset.agentFollowing === 'false' && (list.scrollTop <= 2 || Boolean(first() && first() !== earlierBefore)) : first() !== earlierBefore && Boolean(first())
      if (earlier.length === 0 && list.scrollTop > 2) {
        earlierBefore = first()
        if (seekMountedActivity(list, run, '')) { firstSeek = acted = true; return false }
      }
      if (earlier.length !== 1 || earlier[0]!.getAttribute('aria-busy') === 'true') return false
      holdMountedReading(list)
      earlier[0]!.scrollIntoView({block:'center'})
      if (!drawn(earlier[0]) || !reachable(earlier[0])) return false
      earlierBefore = first()
      earlier[0]!.click()
      acted = true
      return false
    }
    if (detail.kind === 'files-open' || detail.kind === 'files-fold') {
      if (!durable || obs.overlay || obs.overlayStack?.length || !obs.owner || Number(detail.id) > durable.turns) return false
      const answerRun = `hobkin:${durable.id}:${detail.id}`
      const buttons = by(active, '[data-agent-answer-turn] section[aria-label="Task changes"] button[data-step-toggle]', node => node.closest('[data-agent-answer-run]')?.getAttribute('data-agent-answer-run') === answerRun && node.closest('[data-agent-answer-turn]')?.getAttribute('data-agent-answer-turn') === detail.id)
      if (buttons.length !== 1 || acted && row !== buttons[0]) return false
      row = buttons[0]
      if (!row) return false
      const expanded = detail.kind === 'files-open' ? 'true' : 'false'
      if (!acted) {
        row.scrollIntoView({block:'center'})
        if (!drawn(row) || !reachable(row)) return false
        if (row.getAttribute('aria-expanded') !== expanded) row.click()
        acted = true
      }
      return drawn(row) && row.getAttribute('aria-expanded') === expanded
    }
    if (detail.kind === 'child') {
      // The native strip can include retained live rows belonging to earlier durable turns. Completed
      // Teams agents are not in this strip (stillShown); their exact reports remain transcript entries.
      const belongs = (job: string) => job === run || !!durable && job.startsWith(`hobkin:${durable.id}:`) && /^[1-9]\d*$/.test(job.slice(`hobkin:${durable.id}:`.length)) && Number(job.split(':').at(-1)) <= durable.turns
      const nativeChildren = agent === '#main' ? latest.snapshot.mainChildren ?? [] : Object.entries(latest.snapshot.jobChildren ?? {}).filter(([job]) => belongs(job)).flatMap(([,children]) => children)
      const teams = Object.entries(latest.snapshot.teamsAgents ?? {}).filter(([job]) => belongs(job)).flatMap(([job,children]) => children.filter(item => ['running','queued'].includes(item.state)).map(item => `teams:${job}/${item.key}`))
      if (detail.id.startsWith('helper:') ? nativeChildren.filter(item => item.id && `helper:${item.id}` === detail.id).length !== 1 : teams.filter(id => id === detail.id).length !== 1) return false
      const nav = useNavigator.getState(), ids = nav.rows[agent]
      if (!ids || ids.filter(id => id === detail.id).length !== 1) return false
      if (acted) {
        const popups = by(page, '[data-agent-navigator-owner]', node => node.dataset.agentNavigatorOwner === agent && node.dataset.agentNavigatorChild === detail.id && drawn(node))
        return obs.overlay === 'dialog' && obs.overlayStack?.length === 1 && obs.overlayStack[0] === 'popover' && nav.open?.agent === agent && nav.open.at === detail.id && popups.length === 1
      }
      if (obs.overlay || obs.overlayStack?.length || !obs.owner) return false
      const rows = by(active, '[data-agent-navigator-row]', node => node.dataset.agentNavigatorRow === detail.id && node.closest('[data-agent-navigator-strip]')?.getAttribute('data-agent-navigator-strip') === agent && drawn(node))
      if (rows.length !== 1 || !reachable(rows[0]!)) return false
      acted = openNavigator(agent, {at:detail.id,from:rows[0]})
      return false
    }
    if (obs.overlay || obs.overlayStack?.length || !obs.owner) return false
    const liveFeed = agent === '#main' ? latest.snapshot.mainActivity : (latest.snapshot.jobActivity as Record<string, readonly ActivityEntry[]> | undefined)?.[run]
    const liveEntries = Array.isArray(liveFeed) ? liveFeed.filter(item => item.id === entryId) : []
    if (liveEntries.length > 1 || detail.kind.startsWith('step') && liveEntries.length !== 1) return false
    const rows = by(active, '[data-step-key][data-step-run]', node => node.dataset.stepRun === run && (node.dataset.stepEntries ?? '').split('\n').includes(entryId))
    if (!rows.length && !sought) {
      const list = transcript()
      if (list && (seekMountedActivity(list, run, entryId) || seekMountedWhole(list, run, entryId))) { holdMountedReading(list); sought = true }
      return false
    }
    if (rows.length !== 1 || (acted && row !== rows[0])) return false
    row = rows[0]
    if (!row) return false
    const [savedEpoch, ...savedIds] = (row.dataset.stepSaved ?? '').split('\n')
    if (!liveEntries.length && (savedEpoch !== String(latest.epoch) || !savedIds.includes(entryId))) return false
    const [authorityEpoch, ...authorityIds] = (row.dataset.stepAuthority ?? '').split('\n')
    if (saved && (authorityEpoch !== String(latest.epoch) || !authorityIds.includes(entryId))) return false
    if (detail.kind === 'entry-detail' || detail.kind === 'entry-more') {
      const reader = transcript()
      if (reader) holdMountedReading(reader)
      // Open only native group headers that explicitly contain the requested entry. Never choose a sibling by text.
      const groups = by(row,'button[data-step-group][aria-expanded="false"]',node => (node.dataset.stepGroup ?? '').split('\n').includes(entryId))
      if (groups.length) {
        if (groups.length !== 1 || opened.has(groups[0]!)) return false
        const group = groups[0]!
        group.scrollIntoView({block:'center'})
        if (!drawn(group) || !reachable(group)) return false
        opened.add(group); group.click(); return false
      }
      const cards = by(row,'[data-step-detail]',node => node.dataset.stepDetail === entryId || (node.dataset.stepDetailEntries ?? '').split('\n').includes(entryId))
      if (cards.length !== 1) return false
      const card = cards[0]!
      const controls = by(card,'button[data-step-toggle]',node => node.closest('[data-step-detail]') === card && !(node as HTMLButtonElement).disabled)
      if (controls.length !== 1) return false
      const control = controls[0]!
      control.scrollIntoView({block:'center'})
      if (!drawn(control) || !reachable(control)) return false
      if (card.hasAttribute('data-step-proof')) {
        if (detail.kind !== 'entry-detail') return false
        if (!acted) { control.focus({preventScroll:true}); acted = true }
        return page.activeElement === control
      }
      if (control.getAttribute('aria-expanded') !== 'true') {
        if (opened.has(control)) return false
        opened.add(control); control.click(); return false
      }
      if (card.hasAttribute('data-step-report') && card.dataset.stepReport !== 'read') return false
      if (detail.kind === 'entry-detail') return drawn(control)
      const full = by(card,'button[data-step-full-output]',node => node.closest('[data-step-detail]') === card)
      const next = by(card,'button[data-step-more]',node => node.closest('[data-step-detail]') === card)
      if (more) {
        if (more.card !== card) return false
        if (more.whole) return by(card,'[data-step-output-state="read"]',node => node.closest('[data-step-detail]') === card && drawn(node)).length === 1
        return next.length === 0 || next.length === 1 && Number(next[0]!.dataset.stepLeft) < Number(more.left)
      }
      const candidates = full.length ? full : next
      if (candidates.length !== 1) return false
      const button = candidates[0]!
      button.scrollIntoView({block:'center'})
      if (!drawn(button) || !reachable(button)) return false
      more = {card,left:button.dataset.stepLeft,whole:full.length === 1}; button.click(); return false
    }
    if (detail.kind === 'step' || detail.kind === 'saved-step') {
      if (!acted) { const reader = transcript(); if (reader) holdMountedReading(reader); row.scrollIntoView({block:'center'}); row.focus({preventScroll:true}); acted = true }
      return drawn(row) && page.activeElement === row
    }
    const primary = by(row,'button[data-step-group][aria-expanded]',node => node.closest('[data-step-key]') === row && !node.closest('[data-script-step]') && (node.dataset.stepGroup ?? '').split('\n').includes(entryId))
    const toggles = primary.length ? primary : by(row,'button[data-step-toggle][aria-expanded]',node => node.closest('[data-step-key]') === row && !node.closest('[hidden]'))
    if (toggles.length !== 1) return false
    const toggle = toggles[0]!, expanded = ['step-open','saved-open'].includes(detail.kind) ? 'true' : 'false'
    if (!acted) { toggle.scrollIntoView({block:'center'}); if (!drawn(toggle) || !reachable(toggle)) return false; if (toggle.getAttribute('aria-expanded') !== expanded) toggle.click(); acted = true }
    return drawn(toggle) && toggle.getAttribute('aria-expanded') === expanded
  }
}
