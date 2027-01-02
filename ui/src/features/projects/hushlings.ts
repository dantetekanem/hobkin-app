import { blankProject, makeItem, type Project } from './model.ts'

// A proposed location study, not the game's shot order or a copy of its review decisions.
// Only paths live here. The viewer loads artwork from the user's Mac when the preview opens.
const stills = [
  ['porch', 'The farmhouse', 'Farmhouse/Front', 'Hold on the empty porch. Which window do you look at first?', 'Exterior', 'Wide'],
  ['fire', 'A room still warm', 'Environment/09-Fire-and-bookcase', 'Let the hearth pull us inside. The stairs on the right lead into the next shot.', 'Interior', 'Wide'],
  ['landing', 'The landing', 'Environment/10-Landing-at-night', 'Carry the amber light upstairs. Compare the open doorway with the blue windows downstairs.', 'Interior', 'Medium'],
  ['yard', 'Beyond the swings', 'Farmhouse/Backyard', 'Cut back to daylight. Use the red shed to lead the eye to the trees.', 'Exterior', 'Wide'],
  ['trail', 'Edge of the woods', 'Environment/01-Edge-of-the-woods', 'Follow the bend in the path. Keep the house just out of sight.', 'Woods', 'Wide'],
  ['pine', 'The lightning pine', 'Environment/05-The-lightning-pine', 'Give the eye time to find the opening at the foot of the tree.', 'Woods', 'Medium'],
  ['roots', 'Under the roots', 'Environment/06-Under-the-roots', 'End on the apple core. Does the light beyond the roots feel inviting or dangerous?', 'Woods', 'Close'],
] as const

const study = stills.map(([id, title, file, body], index) => ({
  ...makeItem(id, 'Art', { title, body, path: `ConceptArt/${file}.jpg` }, 0),
  position: { x: (index < 3 ? index : index - 3) * 300, y: index < 3 ? 0 : 250 },
}))

const sources = [
  ['direction', 'Light as a thread', '', 'A location study, separate from the opening cinematic. Compare the hearth, the landing and the glow under the roots. Keep the light warm. Vary how safe it feels.', 3, 0],
  ['staging', 'Cinematic notes', 'Story/cinematics/README.md', 'How shots follow the screenplay and recorded takes.', 0, 2],
  ['opening', 'Opening shot list', 'Story/cinematics/opening.json', 'Camera beats, timing and the handoff to play.', 1, 2],
  ['script', 'Screenplay', 'Story/screenplay.json', 'The source beats behind the opening.', 2, 2],
] as const

export const exampleStudio: Project = {
  ...blankProject('example-studio', 'Example Studio', '~/Projects/Example', ''),
  items: [...study, ...sources.map(([id, title, path, body, column, row]) => ({
    ...makeItem(id, path ? 'File' : 'Note', { title, path, body }, 0), position: { x: column * 300, y: row * 250 },
  }))],
  board: study.map(i => i.id),
  links: [['porch', 'fire'], ['fire', 'landing'], ['landing', 'direction'], ['yard', 'trail'], ['trail', 'pine'],
    ['pine', 'roots'], ['pine', 'direction'], ['staging', 'opening'], ['opening', 'script'], ['staging', 'trail']]
    .map(([from, to]) => ({ from, to })),
  tables: [{
    id: 'locations', name: 'Location study',
    fields: [{ id: 'place', name: 'Setting', kind: 'text' }, { id: 'camera', name: 'Framing', kind: 'text' },
      { id: 'seconds', name: 'Hold (s)', kind: 'number' }, { id: 'check', name: 'Continuity checked', kind: 'check' }],
    rows: stills.map(([item, , , , place, camera], index) => ({
      id: `shot-${item}`, item, cells: { place, camera, seconds: String([4, 3, 4, 2, 3, 5, 4][index]), check: 'false' },
    })),
  }],
}

/** @deprecated Use `exampleStudio`. Kept as an alias so existing imports stay compatible. */
export const hushlings: Project = exampleStudio
