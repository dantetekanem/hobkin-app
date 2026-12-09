import { isProofId, type OpenProofAction, type ProofWindowReceipt } from 'hobkin/src/cli/proof/window-contract.mjs'
import type { ProofRun } from '#shared/protocol/proofs.ts'
import { useView } from '@/app/view-store.ts'
import { openRunAmong } from './open-run.ts'
import { failuresOf } from './failures.ts'
import { keep } from './kept.ts'
import { siblingAt } from './siblings.ts'
import { applyGraphDisplay, graphDisplayShown } from './graph/drive-display.ts'
import { applyMathDisplay, mathDisplayShown } from './math/drive-display.ts'
import { graphStepShown, selectGraphStep } from './graph/drive-selection.ts'
import { mathDefinitionShown, mathStepShown, selectMathDefinition, selectMathStep } from './math/drive-selection.ts'
import type { UiDriveObservation } from '@/app/ui-drive.ts'

interface MountedRun { run: ProofRun; complete: boolean; owner: string }
const mounted = new WeakMap<HTMLElement, MountedRun>()
export function bindProofWindow(root: HTMLElement, run: MountedRun): () => void {
  mounted.set(root, run)
  return () => { if (mounted.get(root) === run) mounted.delete(root) }
}
export type ProofLanding = (next: UiDriveObservation) => ProofWindowReceipt | 'pending' | 'unavailable'

/** A proof page can load older runs through its normal proof.get read. Never request a new check. */
export function openMountedProof(action: OpenProofAction, page: Document, drawn: (element: Element|null|undefined) => element is HTMLElement, owner: string, mayAct: () => boolean): ProofLanding | undefined {
  if (!mayAct()) return
  const drawnRoot = () => {
    const roots = [...page.querySelectorAll<HTMLElement>('[data-proof-page]')].filter(drawn)
    return roots.length===1 ? roots[0] : null
  }
  if ('adjacent' in action) {
    const root=drawnRoot()
    if (!root || useView.getState().screen!=='proof' || useView.getState().openProof!==action.id) return
    const binding=mounted.get(root), header=root.querySelector<HTMLElement>('[data-proof-model-position]')
    if (!binding || binding.owner!==owner || binding.run.id!==action.id || !drawn(header) || header.dataset.proofModelPosition!==action.id) return
    const siblings=header.dataset.proofModelSiblings?.split(' ') ?? []
    if (!siblings.every(isProofId) || new Set(siblings).size!==siblings.length) return
    const target=siblingAt(siblings,action.id,action.adjacent==='previous'?-1:1)
    const control=header.querySelector<HTMLButtonElement>(`[data-proof-adjacent="${action.adjacent}"]`)
    if (!target || !drawn(control) || control.disabled || control.getAttribute('aria-disabled')==='true' || control.dataset.proofAdjacentTarget!==target || !mayAct()) return
    openRunAmong(target,siblings)
    return next => {
      if (!mayAct() || useView.getState().openProof!==target || drawnRoot()!==root) return 'unavailable'
      if (next.screen!=='proof' || next.selection!==`proof:${target}`) return 'pending'
      const current=mounted.get(root), shown=root.querySelector<HTMLElement>('[data-proof-model-position]')
      if (!current || current.owner!==owner || current.run.id!==target || !drawn(shown) || shown.dataset.proofModelPosition!==target || shown.dataset.proofModelSiblings!==siblings.join(' ')) return 'pending'
      return {id:target,source:action.id,adjacent:action.adjacent}
    }
  }
  if ('options' in action && useView.getState().screen==='proof' && useView.getState().openProof===action.id) {
    const root=drawnRoot(), binding=root && mounted.get(root)
    if (!binding || binding.owner!==owner || binding.run.id!==action.id) return
  }
  keep(action.id, { tab: action.part, landing: null })
  if (!('options' in action) || useView.getState().screen!=='proof' || useView.getState().openProof!==action.id) openRunAmong(action.id)
  if ('options' in action) {
    let prepared=false, focused=false
    let pinned: HTMLElement | null = null
    return next=>{
      if (!mayAct() || useView.getState().openProof!==action.id) return 'unavailable'
      if (next.screen!=='proof' || next.selection!==`proof:${action.id}`) return 'pending'
      const root=drawnRoot(); if (pinned && root!==pinned) return 'unavailable'; if (!root) return 'pending'
      const binding=mounted.get(root); if (!binding || binding.run.id!==action.id) return 'pending'
      if (binding.owner!==owner) return 'unavailable'
      pinned=root
      if (!binding.complete) return 'pending'
      const {run}=binding
      if (action.part==='graph' ? !run.graph && !run.trace?.length : !run.definitions.length && !run.proof?.obligations.length) return 'unavailable'
      const part=root.querySelector<HTMLElement>(`[data-proof-drive-part="${action.part}"]`)
      const content=part?.querySelector<HTMLElement>(action.part==='graph'?'[data-proof-graph-run]':'[data-math-run]')
      if (!content || (action.part==='graph'?content.dataset.proofGraphRun:content.dataset.mathRun)!==action.id) return 'pending'
      if (!prepared) {
        if (!mayAct() || !(action.part==='graph'?applyGraphDisplay(run,action.options):applyMathDisplay(run,action.options))) return 'unavailable'
        prepared=true
      }
      const detail=action.part==='graph'?graphDisplayShown(root,run,action.options):mathDisplayShown(root,run,action.options)
      if (!detail) return 'pending'
      if (!focused) { if (!mayAct()) return 'unavailable'; detail.scrollIntoView({block:'nearest'}); focused=true }
      if (!drawn(detail)) return 'pending'
      return action.part==='graph'?{id:action.id,part:'graph',options:action.options}:{id:action.id,part:'math',options:action.options}
    }
  }
  let prepared = false, focused = false, step = action.step
  return next => {
    if (!mayAct() || useView.getState().openProof !== action.id) return 'unavailable'
    if (next.screen !== 'proof' || next.selection !== `proof:${action.id}`) return 'pending'
    const roots = [...page.querySelectorAll<HTMLElement>('[data-proof-page]')].filter(drawn)
    if (roots.length !== 1) return 'pending'
    const root = roots[0]!
    const binding = mounted.get(root)
    if (!binding || binding.owner!==owner || binding.run.id !== action.id) return 'pending'
    const {run, complete} = binding
    if (!prepared) {
      if (action.part !== 'run' && !complete) return 'pending'
      if (action.part === 'graph' && !run.graph && !run.trace?.length) return 'unavailable'
      if (action.part === 'math' && !run.definitions.length && !run.proof?.obligations.length) return 'unavailable'
      if (action.failure) {
        const failure = failuresOf(run).find(value => value.part === action.part)
        if (!failure) return 'unavailable'
        step = failure.part === 'graph' ? failure.step+1 : failure.index+1
      }
      if (step !== null && action.part === 'math' && run.proof?.obligations[step-1]?.status === 'pending') return 'unavailable'
      if (step !== null && !(action.part === 'graph' ? selectGraphStep(run, step) : selectMathStep(run,step))) return 'unavailable'
      if (action.definition !== null && !selectMathDefinition(run,action.definition)) return 'unavailable'
      prepared = true
    }
    if (action.failure) {
      const failure = failuresOf(run).find(value => value.part === action.part)
      if (!failure || step !== (failure.part === 'graph' ? failure.step+1 : failure.index+1)) return 'unavailable'
    }
    const part = root.querySelector<HTMLElement>(`[data-proof-drive-part="${action.part}"]`)
    if (!part) return 'pending'
    const content = action.part === 'graph' ? part.querySelector<HTMLElement>('[data-proof-graph-run]') : action.part === 'math' ? part.querySelector<HTMLElement>('[data-math-run]') : part.querySelector<HTMLElement>('[data-proof-part="run"]')
    if (!content || action.part === 'graph' && content.dataset.proofGraphRun !== action.id || action.part === 'math' && content.dataset.mathRun !== action.id) return 'pending'
    if (step !== null && !(action.part === 'graph' ? graphStepShown(root,step,action.id) : mathStepShown(root,step))) return 'pending'
    if (action.definition !== null && !mathDefinitionShown(root,action.definition)) return 'pending'
    const detail = step !== null ? (action.part === 'graph' ? part.querySelector<HTMLElement>('[data-proof-graph-inspector]') : part.querySelector<HTMLElement>('[data-math-step-detail]')) : action.definition !== null ? part.querySelector<HTMLElement>('[data-block][aria-pressed="true"]') : content
    if (!detail) return 'pending'
    if (!focused) {
      if (!mayAct()) return 'unavailable'
      detail.scrollIntoView({block:'nearest'})
      focused = true
    }
    if (!drawn(detail)) return 'pending'
    return {id:action.id,part:action.part,step,failure:action.failure,definition:action.definition}
  }
}
