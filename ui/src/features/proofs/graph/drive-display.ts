import type { ProofRun } from '#shared/protocol/proofs.ts'
import { keepGraph, keptOf, type GraphShows, type KeptGraph } from '../kept.ts'
import { pickQualifiedState } from './drive-selection.ts'
import { aroundPicture, defaultLens, groupedPicture, pathPicture, stateGraph, type Picture, type StateGraph } from './model.ts'
import { findStates, parseQuery } from './search.ts'
import { lensesOf, type Lens } from './values.ts'

export interface GraphDisplayRequest {
  view?: GraphShows | null
  lens?: string | null
  search?: string | null
  state?: string | null
}

/** Shared by the rendered radio choices and the public selection. */
export const GRAPH_VIEWS = [
  { value: 'path', label: 'The counterexample' },
  { value: 'around', label: 'Around it' },
  { value: 'grouped', label: 'By a variable' },
] as const

export function graphViews(hasPath: boolean) {
  return hasPath ? GRAPH_VIEWS : GRAPH_VIEWS.filter(({ value }) => value !== 'path')
}

export function viewOf(chosen: GraphShows | null, hasPath: boolean): GraphShows {
  if (chosen === 'path' && !hasPath) return 'grouped'
  return chosen ?? (hasPath ? 'path' : 'grouped')
}

const EMPTY: Picture = { nodes: [], edges: [], note: '' }
export const MATCH_CHOICES = 200

export function displayPicture(graph: StateGraph, view: GraphShows, lens: Lens | null, match: { ids: ReadonlySet<string>; text: string } | undefined, actions: ProofRun['actions'] | undefined): Picture {
  if (view === 'path') return pathPicture(graph)
  if (view === 'around') return aroundPicture(graph, match ? { match } : {})
  return lens ? groupedPicture(graph, lens, actions) : EMPTY
}

/** Configure the same per-run state used by the native controls, only if every requested choice exists. */
export function applyGraphDisplay(run: ProofRun, request: GraphDisplayRequest): boolean {
  const graph = stateGraph(run)
  const kept = keptOf(run.id).graph
  const hasPath = graph.path.length > 0
  const view = request.view ?? viewOf(kept.view, hasPath)
  if (!graphViews(hasPath).some(choice => choice.value === view)) return false
  const first = graph.nodes.values().next().value
  const lenses = first ? lensesOf(first.vars) : []
  if (request.lens != null && (view !== 'grouped' || lenses.filter(lens => lens.label === request.lens).length !== 1)) return false
  const lens = lenses.find(entry => entry.label === (request.lens ?? kept.lens)) ?? defaultLens(graph)
  const query = request.search ?? kept.query
  const parsed = parseQuery(query, lenses)
  if (request.search != null && (!graph.nodes.size || (parsed != null && !parsed.ok))) return false
  const found = parsed?.ok ? findStates(graph, parsed.query) : []
  const match = parsed?.ok ? { ids: new Set(found), text: parsed.query.text } : undefined
  const patch: Partial<KeptGraph> = {}
  if (request.view != null) patch.view = view
  if (request.lens != null) patch.lens = request.lens
  if (request.search != null) patch.query = query
  if (request.state != null) {
    const id = pickQualifiedState(run.id, graph.nodes, request.state)
    if (id == null || (run.graph?.nodes.filter(node => node.id === id).length ?? 0) > 1) return false
    const picture = displayPicture(graph, view, lens, match, run.outcome === 'checking' ? undefined : run.actions)
    // The matching-state picker offers a capped list independently of the graph's own cap.
    if (!picture.nodes.some(node => node.look !== 'ghost' && node.states.includes(id)) && !found.slice(0, MATCH_CHOICES).includes(id)) return false
    // The address field selects a state, not a particular occurrence of a repeated trace step.
    patch.picked = { id }
  }
  if (Object.keys(patch).length > 0) keepGraph(run.id, patch)
  return true
}

/** Confirm the mounted graph's actual fields and selected inspector, never only the kept request. */
export function graphDisplayShown(root: HTMLElement, run: ProofRun, request: GraphDisplayRequest): HTMLElement | null {
  const mounted = root.querySelector<HTMLElement>('[data-proof-graph-run]')
  if (!mounted || mounted.dataset.proofGraphRun !== run.id) return null
  if (request.view != null && mounted.dataset.proofGraphView !== request.view) return null
  const lens = mounted.querySelector<HTMLSelectElement>('[data-proof-graph-lens]')
  if (request.lens != null && (mounted.dataset.proofGraphView !== 'grouped' || lens?.dataset.proofGraphLens !== request.lens)) return null
  const search = mounted.querySelector<HTMLInputElement>('[data-proof-search]')
  if (request.search != null && (!search || search.disabled || search.value !== request.search)) return null
  if (request.state != null) {
    const detail = mounted.querySelector<HTMLElement>('[data-proof-graph-state]')
    if (!detail || detail.dataset.proofGraphState !== request.state || detail.textContent !== `State ${request.state}`) return null
    return detail
  }
  return mounted
}
