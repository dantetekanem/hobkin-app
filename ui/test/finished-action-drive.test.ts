import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sampleWork } from '../src/features/work/sample.ts'
import { finishedActionRowVersion, finishedActionSelection } from '#shared/protocol/finished-action-navigation.ts'
import { makeFinishedActionMenu } from '../src/features/work/finished-action-drive.ts'

const work = sampleWork()
const card = work.finished.flatMap(g => g.changes).find(c => c.choices.some(choice => choice.value === 'merge'))!
const head = 'a'.repeat(40)
const version = finishedActionRowVersion({ ...card, head })
const key = card.key, project = card.slug

function fixture(verb = 'close-without-merge') {
  let active: unknown, time = 0, valid = true, danger = 0, opened = 0
  const attrs = { 'data-work-action-version': version }
  function node(attributes: Record<string, string>) {
    const mark = { attributes, isConnected: true, closest: () => null, matches: () => attributes['aria-disabled'] === 'true',
      getAttribute: (value: string) => attributes[value] ?? null, focus: () => { active = mark }, scrollIntoView: () => {}, click: () => { danger++ } }
    return mark
  }
  const row = { ...node({ ...attrs, 'data-work-action-row': key, 'data-work-action-project': project, 'data-work-head': head }), querySelectorAll: () => [trigger] }
  const trigger = { ...node({ ...attrs, 'data-work-action-trigger': key, 'data-work-action-mount': ':native:', 'aria-expanded': 'false' }), click: () => { opened++; trigger.attributes['aria-expanded'] = 'true' } }
  const actual = node({ 'data-work-action-option': 'done', 'data-work-action-armed': 'false' })
  const other = node({ 'data-work-action-option': 'merge', 'data-work-action-armed': 'false' })
  let options = [actual, other]
  const menu = { ...node({ ...attrs, 'data-work-try-popup': key, 'data-work-action-popup': ':native:' }), querySelectorAll: () => options }
  let menus = [menu]
  const page = { get activeElement() { return active }, querySelectorAll: () => menus } as unknown as Document
  const drawn = (element: Element | null | undefined): element is HTMLElement => !!element
  const control = makeFinishedActionMenu({ page, key, project, head, verb, version, expires: 1000, drawn, reachable: () => true,
    mayAct: () => valid, clickTrigger: target => { assert.equal(target, trigger); target.click(); return true }, now: () => time })
  return { control, row: row as unknown as HTMLElement, trigger, actual, menu, active: () => active, counts: () => [opened, danger], expire: () => { time = 1000 }, cancel: () => { valid = false },
    replaceOption: () => { options = [{ ...actual }, other] }, replaceMenu: () => { menus = [{ ...menu }] } }
}

test('only the exact native item gets focus; close without merge is not armed or run', () => {
  const f = fixture()
  assert.equal(f.control.open(f.row), true)
  assert.equal(f.control.focus(), false)
  assert.equal(f.active(), f.actual)
  assert.equal(f.control.focus(), true)
  assert.deepEqual(f.counts(), [1, 0])
})

test('stale row, wrong head, expired handoff, disabled/armed choice, and same-label replacements cannot certify action selection', () => {
  for (const kind of ['wrong-head', 'expired-before', 'version', 'expired-after', 'cancel-after', 'armed', 'disabled', 'option', 'menu', 'row']) {
    const f = fixture()
    if (kind === 'wrong-head') f.row.setAttribute?.('data-work-head', 'wrong') // simple fixture attributes below
    const attrs = (f.row as unknown as { attributes: Record<string,string> }).attributes
    if (kind === 'wrong-head') attrs['data-work-head'] = 'wrong'
    if (kind === 'version') attrs['data-work-action-version'] = 'stale'
    if (kind === 'expired-before') f.expire()
    if (['wrong-head', 'version', 'expired-before'].includes(kind)) {
      assert.equal(f.control.open(f.row), false, kind)
      assert.deepEqual(f.counts(), [0, 0], kind)
      continue
    }
    assert.equal(f.control.open(f.row), true, kind)
    if (kind === 'armed') f.actual.attributes['data-work-action-armed'] = 'true'
    if (kind === 'disabled') f.actual.attributes['aria-disabled'] = 'true'
    assert.equal(f.control.focus(), false, kind)
    if (kind === 'expired-after') f.expire()
    if (kind === 'cancel-after') f.cancel()
    if (kind === 'option') f.replaceOption()
    if (kind === 'menu') f.replaceMenu()
    if (kind === 'row') Object.assign(f.row, { isConnected: false })
    assert.equal(f.control.focus(), false, kind)
    assert.deepEqual(f.counts(), [1, 0], kind)
  }
})

test('upper-stack Ask focuses the exact closed native button and does not open a composer or send words', () => {
  let active: unknown, time = 0, authority = true, clicks = 0
  const exact = { 'data-work-action-project': project, 'data-work-head': head, 'data-work-action-version': version }
  function node(attributes: Record<string, string>) {
    const mark = { attributes, isConnected: true, closest: () => null, matches: () => attributes['aria-disabled'] === 'true', getAttribute: (name: string) => attributes[name] ?? null, focus: () => { active = mark }, scrollIntoView: () => {}, click: () => { clicks++ } }
    return mark
  }
  const layer = node({ ...exact, 'data-work-action-row': key, 'aria-expanded': 'true' })
  const button = node({ 'data-work-action-inline': 'ask-changes', 'aria-expanded': 'false' })
  let buttons = [button]
  const detail = { ...node({ ...exact, 'data-work-action-inline-row': key }), querySelectorAll: () => buttons }
  const page = { get activeElement() { return active } } as unknown as Document
  const make = () => makeFinishedActionMenu({ page, key, project, head, version, verb: 'ask-changes', expires: 1000, drawn: (element): element is HTMLElement => !!element, reachable: () => true, mayAct: () => authority, clickTrigger: () => { clicks++; return true }, now: () => time })
  const focus = (control: ReturnType<typeof make>) => control.focusInline(layer as unknown as HTMLElement, detail as unknown as HTMLElement)
  const control = make()
  assert.equal(focus(control), false)
  assert.equal(active, button)
  assert.equal(focus(control), true)
  buttons = [{ ...button }]
  assert.equal(focus(control), false, 'replacement with identical markers cannot certify')
  buttons = [button, { ...button }]
  assert.equal(focus(make()), false, 'ambiguous button')
  buttons = [button]
  layer.attributes['aria-expanded'] = 'false'
  assert.equal(focus(make()), false, 'folded native layer')
  layer.attributes['aria-expanded'] = 'true'
  button.attributes['aria-expanded'] = 'true'
  assert.equal(focus(make()), false, 'already-open composer')
  button.attributes['aria-expanded'] = 'false'
  authority = false
  assert.equal(focus(make()), false, 'lost authority')
  authority = true; time = 1000
  assert.equal(focus(make()), false, 'expired reference')
  assert.equal(clicks, 0)
})

test('exact offered choice and complete row version survive transport, not updated-at/title or offer changes', () => {
  const row = { ...card, head }
  assert.equal(finishedActionRowVersion(JSON.parse(JSON.stringify(row))), version)
  const update = (change: typeof row) => ({ ...work, finished: [{ ...work.finished[0]!, changes: [change] }] })
  assert.equal(finishedActionSelection(update(row), project, key, head, 'merge'), version)
  assert.equal(finishedActionSelection(update({ ...row, title: `${row.title} updated` }), project, key, head, 'merge') === version, false)
  assert.equal(finishedActionSelection(update(row), project, key, 'b'.repeat(40), 'merge'), undefined)
  assert.equal(finishedActionSelection(update({ ...row, choices: [] }), project, key, head, 'merge'), undefined)
  const merge = row.choices.find(choice => choice.value === 'merge')!
  assert.equal(finishedActionSelection(update({ ...row, choices: [merge, merge] }), project, key, head, 'merge'), undefined)
  const ask = { ...row, left: null }
  assert.equal(finishedActionSelection(update(ask), project, key, head, 'ask-changes'), finishedActionRowVersion(ask))
  assert.equal(finishedActionSelection(update(ask), project, key, head, 'reply'), undefined)
})

import { makeFinishedDraft, mountFinishedDraft } from '../src/features/work/finished-action-drive.ts'
import { activateMenuItem, menuItemsOf, type MenuItem } from '../src/features/work/row-menu.ts'
import { submitReply } from '../src/features/work/change-controls.tsx'
import { commandFor } from '../src/features/work/actions.ts'
import { parseOpenWorkArgs, matchesWorkReceipt } from 'hobkin/src/cli/work/window-contract.mjs'

test('native draft handoff opens only the empty composer and a later Send or Cancel is independent', () => {
  for (const outcome of ['send', 'cancel', 'existing', 'replace', 'stale']) {
    let active: unknown, opened = outcome === 'existing', authority = true, effects: unknown[] = []
    const words = 'Fixture draft'
    const meta = { isConnected: true, closest: () => null, matches: () => false }
    const page = { get activeElement() { return active } } as unknown as Document
    class Textarea {
      isConnected = true; disabled = false; private text = outcome === 'existing' ? 'Human draft' : ''
      get value() { return this.text } set value(value: string) { this.text = value }
      ownerDocument = { defaultView: { HTMLTextAreaElement: Textarea, Event } }
      closest = () => null; matches = () => false; focus = () => { active = this }
      dispatchEvent = (event: Event) => { assert.equal(event.type, 'input'); return true }
    }
    let field = new Textarea()
    mountFinishedDraft(field as unknown as HTMLTextAreaElement, words => { field.value=words; return true })
    const button = { ...meta, getAttribute: (name: string) => name === 'aria-expanded' ? String(opened) : 'ask-changes' }
    const row = { ...meta, querySelectorAll: (selector: string) => selector.startsWith('textarea') ? opened ? [field] : [] : [button] } as unknown as HTMLElement
    const land = makeFinishedDraft(words, 'ask-changes', () => authority, () => true, () => { opened = true; return true }, page)
    assert.equal(land(row), false)
    if (outcome === 'existing') { assert.equal(field.value, 'Human draft'); assert.equal(land(row), false); continue }
    if (outcome === 'stale') authority = false
    assert.equal(land(row), false)
    if (outcome === 'replace') field = new Textarea()
    assert.equal(land(row), false)
    const success = land(row)
    assert.equal(success, outcome === 'send' || outcome === 'cancel')
    assert.equal(effects.length, 0, 'draft is not execution')
    if (outcome === 'send') submitReply(field.value, false, note => effects.push(commandFor({ do:'change', change: {...card, head}, choice:'changes', note })))
    if (outcome === 'cancel') { opened = false; field = new Textarea() }
    assert.deepEqual(effects, outcome === 'send' ? [{name:'work.change', args:{slug:card.slug,item:card.item,action:'ask',note:words,head,at:card.at!,branch:card.branch!,pr:card.pr}}] : [])
  }
})

test('native menu human activation uses offered close, refresh and Change Review handlers with inert effects', () => {
  const row = { ...card, head, choices: [{value:'done',label:'Close'}, {value:'refreshMerge', label:'Refresh and merge'}, {value:'review',label:'Review again'}] } as typeof card
  const options = menuItemsOf(row,{canReview:true,reviewing:false,canReply:true})
  const effects: unknown[] = []; let armed: string | undefined
  const handlers = { review: () => effects.push('view'), open: () => effects.push('open'), again: () => effects.push('change-review'), reply: () => effects.push('reply'), arm: (id:string) => {armed=id}, choose: (choice: NonNullable<MenuItem['choice']>) => effects.push(commandFor({do:'change',change:row,choice})) }
  const close = options.find(item=>item.id === 'done')!, refresh = options.find(item=>item.id === 'refreshMerge')!, again=options.find(item=>item.kind==='again')!
  assert.deepEqual(effects, []) // focus never calls the ordinary handler
  activateMenuItem(close, false, handlers); assert.equal(armed,'done'); assert.deepEqual(effects,[])
  armed=undefined // native menu dismissal cancels first press
  activateMenuItem(close, armed===close.id, handlers); assert.deepEqual(effects,[])
  activateMenuItem(close, armed===close.id, handlers)
  activateMenuItem(refresh, false, handlers)
  activateMenuItem(again, false, handlers)
  assert.deepEqual(effects,[{name:'work.change',args:{slug:row.slug,item:row.item,action:'done',head,at:row.at!,branch:row.branch!,pr:row.pr}},{name:'work.change',args:{slug:row.slug,item:row.item,head,action:'refresh-merge'}},'change-review'])
})

test('draft is only in the request, and a matching receipt attests it without echoing words', () => {
  const { action } = parseOpenWorkArgs(['--item',key,'--part','action','--head',head,'--verb','ask-changes','--version',version,'--expires',String(Date.now()+60_000),'--draft',"-Review it's wording"])
  assert.ok(action.kind === 'open-work')
  const {kind, draft, ...selector}=action
  assert.equal(draft,"-Review it's wording")
  const receipt={...selector,tab:'work',project,menu:'inline',drafted:true}
  assert.equal(matchesWorkReceipt(action,receipt),true)
  assert.equal(matchesWorkReceipt(action,{...receipt,draft}),false)
  assert.equal(matchesWorkReceipt(action,{...receipt,drafted:undefined}),false)
  assert.throws(()=>parseOpenWorkArgs(['--item',key,'--part','action','--head',head,'--verb','merge','--version',version,'--expires',String(Date.now()+60_000),'--draft','No']))
})
