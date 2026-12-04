import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_PET, PETS, PET_CHOICES, characterPet, drawingOf, petOr } from '../src/avatar/pets.ts'

test('hobkin wears Ears until the user picks another pet', () => {
  assert.equal(DEFAULT_PET, 'ears')
  assert.deepEqual([...PETS], ['round', 'ears', 'antenna', 'sprout'], 'the sheet order, so Ears is the second')
})

test('a stored pet the app does not know falls back to Ears', () => {
  assert.equal(petOr('sprout'), 'sprout')
  assert.equal(petOr('hood'), 'ears')
  assert.equal(petOr(undefined), 'ears')
  assert.equal(petOr(3), 'ears')
})

test('the pet is kept with the window settings, and settings saved before it load with Ears', async () => {
  const values = new Map<string, string>()
  const savedBeforePets = { version: 4, state: { movement: 'still', typeFace: 'geist' } }
  values.set('hobkin-client-settings', JSON.stringify(savedBeforePets))
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    },
  })

  try {
    const { useSettings } = await import('../src/features/settings/store.ts')
    assert.equal(useSettings.getState().movement, 'still', 'the saved settings loaded')
    assert.equal(useSettings.getState().pet, 'ears', 'a save from before the pets has none, so Ears')

    // PetChoice.tla: exhaust the seven initial states and all 35 Select / 7 Reload edges.
    const observe = () => {
      const choice = petOr(useSettings.getState().pet)
      return {
        saved: JSON.parse(values.get('hobkin-client-settings')!).state.pet,
        choice,
        setup: characterPet(choice),
        tinted: drawingOf({ choice, tint: 'red' }),
        decoration: drawingOf({ choice }),
      }
    }
    const expected = (saved: unknown) => {
      const choice = saved === 'round' || saved === 'antenna' || saved === 'sprout' || saved === 'none' ? saved : 'ears'
      return {
        saved,
        choice,
        setup: choice === 'none' ? 'ears' : choice,
        tinted: choice === 'none' ? 'dot' : 'pet',
        decoration: choice === 'none' ? 'nothing' : 'pet',
      }
    }
    const load = async (saved: unknown) => {
      useSettings.getState().setPet('ears')
      // The model abstracts older-version migrations; exercise current-version storage.
      values.set('hobkin-client-settings', JSON.stringify({ version: 6, state: { pet: saved } }))
      await useSettings.persist.rehydrate()
    }
    for (const initial of [...PET_CHOICES, undefined, 'hood']) {
      await load(initial)
      assert.deepEqual(observe(), expected(initial))
      await useSettings.persist.rehydrate()
      assert.deepEqual(observe(), expected(initial))
      for (const choice of PET_CHOICES) {
        await load(initial)
        useSettings.getState().setPet(choice)
        assert.deepEqual(observe(), expected(choice))
        await useSettings.persist.rehydrate()
        assert.deepEqual(observe(), expected(choice))
      }
    }
    // An incompatible Select that changes the face without saving must be rejected.
    await load('ears')
    useSettings.getState().setPet('sprout')
    values.set('hobkin-client-settings', JSON.stringify({ version: 6, state: { pet: 'ears' } }))
    assert.throws(() => assert.deepEqual(observe(), expected('sprout')), { name: 'AssertionError' })

    const design = { id: 'fox', name: 'Fox', color: '#ab5252', eyes: '#ffefda', body: 'M35 185 Q30 70 100 70 L165 185 Z', left: 'M55 103 L42 38 L91 81 Z', right: 'M145 103 L158 38 L109 81 Z' }
    assert.equal(useSettings.getState().wearPet(design), true)
    const stored = values.get('hobkin-client-settings')!
    useSettings.getState().removePet('fox')
    assert.equal(useSettings.getState().pet, 'none')
    values.set('hobkin-client-settings', stored)
    await useSettings.persist.rehydrate()
    assert.equal(useSettings.getState().pet, 'custom:fox')
    assert.deepEqual(useSettings.getState().customPets, [design])

    useSettings.getState().setPet('antenna')
    assert.equal(useSettings.getState().pet, 'antenna')
    assert.equal(JSON.parse(values.get('hobkin-client-settings')!).state.pet, 'antenna', 'kept across reloads')

    useSettings.getState().removePet('fox')
    assert.equal(useSettings.getState().pet, 'antenna', 'removing an inactive design keeps the selected pet')
    assert.deepEqual(useSettings.getState().customPets, [])
    const afterInactiveRemoval = JSON.parse(values.get('hobkin-client-settings')!).state
    assert.equal(afterInactiveRemoval.pet, 'antenna')
    assert.deepEqual(afterInactiveRemoval.customPets, [])
    await useSettings.persist.rehydrate()
    assert.equal(useSettings.getState().pet, 'antenna', 'the selected pet survives reloading after removal')
    assert.deepEqual(useSettings.getState().customPets, [])

    values.set('hobkin-client-settings', JSON.stringify({ version: 4, state: { pet: 'sprout' } }))
    await useSettings.persist.rehydrate()
    assert.equal(useSettings.getState().pet, 'sprout', 'a reload brings the chosen pet back')

    useSettings.getState().setPet('none')
    assert.equal(JSON.parse(values.get('hobkin-client-settings')!).state.pet, 'none', 'No Pet is kept too')
    values.set('hobkin-client-settings', JSON.stringify({ version: 4, state: { pet: 'none' } }))
    await useSettings.persist.rehydrate()
    assert.equal(useSettings.getState().pet, 'none', 'and a reload brings No Pet back')
  } finally {
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('PetChoice model observations reject an incompatible No Pet drawing', () => {
  const check = (drawing: string) => assert.equal(drawing, 'dot')
  check(drawingOf({ choice: 'none', tint: 'red' }))
  assert.throws(() => check('pet'), { name: 'AssertionError' })
})

test('No Pet is a fifth choice after the four, stored as none', () => {
  assert.deepEqual([...PET_CHOICES], ['round', 'ears', 'antenna', 'sprout', 'none'])
  assert.equal(petOr('none'), 'none')
  assert.equal(petOr('nothing'), 'ears', 'an unknown value still loads Ears')
  assert.equal(characterPet('none'), 'ears', 'the setup story keeps a character')
  assert.equal(characterPet('sprout'), 'sprout')
})

test('what a face draws: nothing as decoration, a dot in the agent color, the pet when one is asked for', () => {
  assert.equal(drawingOf({ choice: 'ears' }), 'pet')
  assert.equal(drawingOf({ choice: 'ears', tint: 'red' }), 'pet')
  assert.equal(drawingOf({ choice: 'none' }), 'nothing')
  assert.equal(drawingOf({ choice: 'none', tint: 'red' }), 'dot')
  assert.equal(drawingOf({ choice: 'none', pet: 'ears' }), 'pet', 'an explicit pet is drawn whatever the choice')
  assert.equal(drawingOf({ choice: 'ears', pet: 'none' }), 'outline', 'the Settings preview of No Pet')
})
