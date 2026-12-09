import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { parsePetDesign } from '../src/avatar/custom-pet.ts'
import { MOODS } from '../src/avatar/moods.tsx'
import { Hob } from '../src/avatar/Hob.tsx'
import { useSettings } from '../src/features/settings/store.ts'
import { PalCrab, Pals } from '../src/avatar/Pals.tsx'
import { mountView } from './view-draws.ts'
import { mountCounting } from './render-count.ts'
import { usePetChoice, usePetDesign } from '../src/avatar/use-pet.ts'
import { MessageText } from '../src/features/chat/markdown.ts'

const fox = { id: 'moon-fox', name: 'Moon Fox', color: '#ab5252', eyes: '#ffefda', body: 'M35 185 Q30 70 100 70 Q168 70 165 185 Z', left: 'M55 103 L42 38 L91 81 Z', right: 'M145 103 L158 38 L109 81 Z' }

test('an agent reply previews a pet without changing the selected pet', () => {
  const before = useSettings.getState().pet
  const text = '```hobkin-pet\n' + JSON.stringify(fox) + '\n```'
  assert.doesNotMatch(renderToStaticMarkup(<MessageText text={text} role="user" />), /Use Moon Fox/)
  const html = renderToStaticMarkup(<MessageText text={text} role="assistant" />)
  assert.match(html, /Use Moon Fox/)
  assert.ok(html.includes(fox.body))
  assert.equal(useSettings.getState().pet, before)
})

test('wearing a design keeps its own silhouette, articulated parts and every mood', async () => {
  const design = parsePetDesign(fox)!
  let selected = ''
  function ObserveSelection() {
    const choice = usePetChoice()
    selected = usePetDesign(choice)?.body ?? choice
    return null
  }
  const mounted = await mountCounting(() => <ObserveSelection />)
  try {
    await mounted.change(() => useSettings.getState().wearPet(design))
    assert.equal(selected, fox.body)
    for (const mood of MOODS) {
      const html = renderToStaticMarkup(<Hob mood={mood} design={design} />)
      for (const expected of [fox.body, fox.left, fox.right, `data-mood="${mood}"`, 'hob-ear-l', 'hob-ear-r']) assert.ok(html.includes(expected), expected)
    }
    await mounted.change(() => useSettings.getState().setPet('none'))
    assert.equal(selected, 'none')
    await mounted.change(() => useSettings.getState().setPet('custom:moon-fox'))
    assert.equal(selected, fox.body)
  } finally {
    await mounted.unmount()
    useSettings.getState().removePet(fox.id)
    useSettings.getState().setPet('ears')
  }
})

test('No Pet keeps a waiting Claude agent identifiable without either companion in the header or dock', async () => {
  useSettings.getState().setPet('none')
  const view = await mountView(() => <><Pals hue={240} size={48} mood="confused" asking /><PalCrab size={22} mood="confused" /></>)
  try {
    assert.equal(view.container.childNodes.length, 1)
    assert.equal(view.container.firstChild?.firstChild?.attributes['aria-label'], 'Needs you')
    assert.equal(view.container.firstChild?.attributes.title, 'Claude Code')
  } finally {
    await view.unmount()
    useSettings.getState().setPet('ears')
  }
})

test('only bounded drawings with complete art and plain colors are accepted', () => {
  for (const change of [{ right: '' }, { left: 'M1 1 L9999 1 Z' }, { body: 'M0 0 C Z' }, { body: '<svg/>' }, { color: 'url(https://example.invalid)' }, { id: 'a/b' }]) {
    assert.equal(parsePetDesign({ ...fox, ...change }), null)
  }
})


test('the actual inline offer changes the synthetic test store only after its user button is clicked', async () => {
  const before = useSettings.getState()
  const text = '```hobkin-pet\n' + JSON.stringify(fox) + '\n```'
  const view = await mountView(() => <MessageText text={text} role="assistant" />)
  type Node = typeof view.container
  const walk = (n:Node):Node[] => [n,...n.childNodes.flatMap(walk)]
  try {
    const offer=walk(view.container).find(n=>n.tagName==='BUTTON'&&'data-chat-inline-offer'in n.attributes)!
    assert.equal(offer.textContent,'Use Moon Fox')
    assert.equal(useSettings.getState().pet,before.pet)
    await view.change(()=>offer.click())
    assert.equal(useSettings.getState().pet,'custom:moon-fox')
    assert.equal(offer.textContent,'In use')
  } finally {await view.unmount();useSettings.setState(before,true)}
})
