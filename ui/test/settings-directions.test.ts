import assert from 'node:assert/strict'
import { test } from 'node:test'
import { directionsCloseDecision, exactDirectionsDraft, utf8Bytes } from '../src/features/settings/directions.ts'

test('the byte count matches what the host saves, for every width of character', () => {
  const samples = [
    '',
    'Be brief.\n',
    'Café, naïve, ü',
    '日本語の指示',
    'Emoji 🦊 and 👩‍💻 joined',
    'a lone high \ud83e and a lone low \udd8a, and a pair in the wrong order \udd8a\ud83e',
    'ends on a high surrogate \ud83e',
  ]
  for (const text of samples) assert.equal(utf8Bytes(text), Buffer.byteLength(text, 'utf8'), JSON.stringify(text))
})


test('the exact mounted baseline returns on revert or visible undo, even with original CRLF', () => {
  const baseline = 'Synthetic\r\nDirections\r\n'
  assert.equal(exactDirectionsDraft(baseline,'Synthetic\nDirections\n'),baseline)
  assert.equal(exactDirectionsDraft(baseline,'Edited\n'),'Edited\n')
})

test('a dirty dismissal warns once and is held while reading or saving', () => {
  assert.equal(directionsCloseDecision(false,false,false),'close')
  assert.equal(directionsCloseDecision(true,false,false),'warn')
  assert.equal(directionsCloseDecision(true,true,false),'close')
  assert.equal(directionsCloseDecision(true,true,true),'hold')
})
