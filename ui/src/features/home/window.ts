import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import type { WidgetsState } from '#shared/protocol/widgets.ts'
import type { HomeModel, HomeAction, HomeRow, HomeTarget } from './types.ts'
import type { HomeProjection, HomeEntry } from '#shared/protocol/ui-drive-home.ts'

export function destination(target: HomeTarget): string {
  switch (target.to) {
    case 'report': case 'routine': case 'action': case 'agent': case 'proof': return `${target.to}:${target.id}`
    case 'screen': return `screen:${target.screen}`
    case 'review': {
      const id = reviewIdOf({kind:'change',slug:target.change.slug,item:target.change.item})
      return targetOfReviewId(id) ? `review:${id}` : 'screen:work'
    }
    case 'pull': {
      const pull = targetOfReviewId(target.url)
      return pull?.kind === 'pull' ? `review:${reviewIdOf(pull)}` : 'unavailable'
    }
    case 'project': return `project:${target.slug}`
    case 'url': return 'external:human'
    default: return target.to
  }
}
export const controlKey = (id: string, verb: string) => JSON.stringify([id, verb])
export const openKey = (id: string, target: HomeTarget) => controlKey(id, destination(target))
const action = ({label, target}: HomeAction) => ({label, destination: destination(target)})
const row = (r: HomeRow): HomeEntry => ({id:r.id,title:r.title,actions:[action(r.action)]})
const ordinary = (r: HomeRow): HomeEntry => ({...row(r), actions:[action(r.action), ...(!r.id.startsWith('reminder:') ? [{label:'Dismiss',destination:'local-dismiss'}] : [])]})

/** Read only the committed board and the very model its components draw. Never call a widget runner. */
export function projectHome(model: HomeModel, board: WidgetsState): HomeProjection {
  const available = model.week.days.length > 0
  return {source:'mounted-home', selectedCard:null, asOf:model.upcoming.day.now, status:available ? 'available' : 'unavailable', sections:board.widgets.map(widget => {
    let entries: HomeEntry[] = [], summary: string | null = null
    switch (widget.kind) {
      case 'stage':
        summary = [model.header.title, model.running.rows.length ? null : model.running.held ? `Work held: ${model.running.held}` : 'Nobody is at work right now.'].filter(Boolean).join(' · ')
        entries = [...model.stack.map(card => ({id:card.id,title:card.title,actions:[action(card.primary),{label:'Choose card',destination:'local-select'}, ...(card.secondary ? [action(card.secondary)] : []), ...(!card.reminder ? [{label:'Later',destination:'local-dismiss'}] : [{label:'Done / Dismiss',destination:'human'}])]})), ...model.running.rows.slice(0,4).map(row), ...[...model.header.chips,...(model.header.line?[{label:model.header.line,target:{to:'screen' as const,screen:'reports' as const}}]:[])].map((chip,i)=>({id:`status:${i}`,title:chip.label,actions:[{label:chip.label,destination:destination(chip.target)}]}))]
        break
      case 'today': summary = model.upcoming.summary; entries = model.upcoming.day.marks.map((mark,i) => ({id:`${mark.at}:${i}`,title:mark.title,actions:[{label:'Choose run',destination:'local-select'},{label:mark.target.to === 'report' ? 'Read report' : 'See routine',destination:destination(mark.target)}]})); break
      case 'needs': entries = model.needs.rows.map(ordinary); break
      case 'problems': entries = model.problems.rows.map(ordinary); break
      case 'week': summary = `${model.week.completed} runs done, ${model.week.unfinished} failed or stopped`; entries = model.week.days.map(day=>({id:day.key,title:day.label,actions:day.openId ? [{label:'Read report',destination:`report:${day.openId}`}] : []})); break
      case 'projects': entries = model.projects.rows.map(row); summary = model.connections.known ? model.connections.summary : null; if (summary) entries.push({id:'connections',title:summary,actions:[{label:'Connections',destination:'screen:integrations'}]}); break
      case 'yolo': summary = model.yolo ? model.yolo.on ? model.yolo.summary : 'Off' : null; entries = [{id:'yolo',title:'YOLO mode',actions:[{label:'Open',destination:'screen:yolo'}]}]; break
      case 'command': {
        const value = board.values[widget.id]
        summary = board.running.includes(widget.id) ? 'Running' : value?.error ? 'Error' : value?.bodyAt ?? null
        if (value?.body?.view === 'list') entries = value.body.rows.map((result, index) => ({id:`${widget.id}:${index}`,title:result.title,actions:result.url ? [{label:'Open',destination:'external:human'}] : []}))
        if (value?.error) entries.push({id:`${widget.id}:repair`,title:'Ask hobkin',actions:[{label:'Ask hobkin',destination:'draft:unsent'}]})
        break
      }
      default: break
    }
    const status = widget.kind === 'yolo' && !model.yolo ? 'unavailable' : widget.kind === 'clock' || widget.kind === 'computer' ? 'unavailable' : widget.kind === 'command' ? board.values[widget.id]?.body || board.values[widget.id]?.error ? 'available' : 'unavailable' : !available ? 'unavailable' : entries.length ? 'available' : widget.kind==='yolo' && model.yolo ? 'available' : 'empty'
    return {id:widget.id,kind:widget.kind,status,title:'title' in widget ? widget.title ?? widget.kind : widget.kind,summary,entries}
  })}
}

const committed = new WeakMap<Element, HomeProjection>()
export function commitHome(node: Element, projection: HomeProjection) {
  committed.set(node, projection)
  return () => { committed.delete(node) }
}
export function observedHome(owner: object): HomeProjection | undefined {
  if (typeof Element === 'undefined' || !(owner instanceof Element)) return
  const nodes = owner.querySelectorAll('[data-ui-home-board]')
  if (nodes.length !== 1) return
  const projection = committed.get(nodes[0]!)
  if (!projection) return
  const stage = nodes[0]!.querySelector<HTMLElement>('[data-ui-home-selected]')
  const widgets = [...(nodes[0]!.querySelectorAll?.<HTMLElement>('[data-ui-home-widget]') ?? [])]
  const selectedCard=stage?.dataset.uiHomeSelected || null
  const suggestions = widgets.filter(node=>['ask-for-widget','board-problem'].includes(node.dataset.uiHomeWidget??'')).map(node=>{
    const id=node.dataset.uiHomeWidget!
    return {id,kind:'suggestion',title:id==='ask-for-widget'?'Ask for a widget':'Board problem',summary:null,status:'available' as const,entries:[{id,title:id==='ask-for-widget'?'Ask for a widget':'Ask hobkin',actions:[{label:id==='ask-for-widget'?'Ask for a widget':'Ask hobkin',destination:'draft:unsent'}]}]}
  })
  return {...projection, selectedCard, sections:[...suggestions.filter(s=>s.id==='board-problem'), ...projection.sections.map(section=>{
    if (section.kind === 'stage' && selectedCard) {
      const cards=section.entries.filter(entry=>entry.actions.some(a=>a.label==='Choose card'))
      const at=cards.findIndex(entry=>entry.id===selectedCard)
      if (at>=0 && cards.length>1) return {...section,entries:section.entries.map(entry=>entry.id===selectedCard ? {...entry,actions:[...entry.actions,{label:'Previous card',destination:`local-prev:${cards[(at+cards.length-1)%cards.length]!.id}`},{label:'Next card',destination:`local-next:${cards[(at+1)%cards.length]!.id}`}]} : entry)}
    }
    if (section.kind !== 'clock' && section.kind !== 'computer') return section
    const widget = widgets.find(node=>node.dataset.uiHomeWidget===section.id)
    const readingNode = widget?.querySelector<HTMLElement>('[data-ui-home-reading]')
    const asOf = Number(readingNode?.dataset.uiHomeAsOf)
    if (!readingNode || !Number.isSafeInteger(asOf) || asOf <= 0) return section
    try {
      const lines: unknown = JSON.parse(readingNode.dataset.uiHomeReading ?? 'null')
      if (!Array.isArray(lines) || !lines.length || !lines.every(line=>typeof line === 'string')) return section
      return {...section,status:'available' as const,reading:{asOf,lines}}
    } catch {return section}
  }), ...suggestions.filter(s=>s.id==='ask-for-widget')]}
}

/** The exact painted native button, scoped to its board widget and logical identity. */
export function homeControl(owner: object, widget: string, id: string, destination: string, eligible: (button: HTMLButtonElement) => boolean): HTMLButtonElement | undefined {
  if (!(owner instanceof Element)) return
  const board = owner.querySelector('[data-ui-home-board]')
  if (!board || !committed.has(board)) return
  const widgets = [...board.querySelectorAll<HTMLElement>('[data-ui-home-widget]')].filter(node => node.dataset.uiHomeWidget === widget)
  if (widgets.length !== 1) return
  const matching = [...widgets[0]!.querySelectorAll<HTMLButtonElement>('button[data-ui-home-control]')].filter(button => button.dataset.uiHomeControl === controlKey(id,destination))
  return matching.length === 1 && !matching[0]!.disabled && eligible(matching[0]!) ? matching[0] : undefined
}
