import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Appearance } from '../src/appearance.ts'
import { AppearanceFile, readThemeImage } from '../src/appearance-file.ts'
import { appearanceRequest } from '../src/appearance-host.ts'

const GREEN = { background: '#050805', surface: '#0a110a', text: '#7dff9a', muted: '#4fbf6a', accent: '#33ff66' }
/** A one-pixel PNG. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const HOUR = 60 * 60 * 1000

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'theme-images-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let now = Date.now()
  const appearance = new Appearance({ onChange: () => {}, file: new AppearanceFile(root), now: () => new Date(now) })
  const file = (name: string, bytes: Uint8Array | string) => {
    const path = join(root, name)
    writeFileSync(path, bytes)
    return path
  }
  return { root, appearance, file, later: (ms: number) => (now += ms) }
}

test('an image the user gave is kept by its bytes, used as a backdrop and read back for the window', async (t) => {
  const { appearance, file } = setup(t)

  const kept = appearance.keepImage(await readThemeImage(file('pixel.png', PIXEL)))
  const keptAgain = appearance.keepImage(await readThemeImage(file('same.png', PIXEL)))

  assert.match(kept.id, /^[0-9a-f]{16}$/)
  assert.deepEqual([kept.type, kept.bytes], ['image/png', PIXEL.length])
  assert.equal(keptAgain.id, kept.id, 'the same bytes are the same image')

  appearance.set(GREEN, 'Pixel', undefined, { backdrop: { image: kept.id, fit: 'tile' } })
  assert.equal(appearanceRequest(appearance)?.style?.backdrop?.image, kept.id)
  assert.deepEqual(appearance.imageData(kept.id), { id: kept.id, type: 'image/png', data: PIXEL.toString('base64') })
  assert.throws(() => appearance.imageData('ffffffffffffffff'), /No theme image has the id/)
})

test('only PNG, JPEG, GIF, WebP and AVIF files of at most 8 MB are kept, never SVG or other files', async (t) => {
  const { file } = setup(t)
  const scriptedSvg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
  // A PNG's first bytes, then more than 8 MB.
  const huge = Buffer.alloc(8 * 1024 * 1024 + 16)
  PIXEL.copy(huge, 0, 0, 16)

  await assert.rejects(readThemeImage(file('drawing.svg', scriptedSvg)), /is not a PNG, JPEG, GIF, WebP or AVIF image/)
  await assert.rejects(readThemeImage(file('notes.txt', 'just words')), /is not a PNG, JPEG, GIF, WebP or AVIF image/)
  await assert.rejects(readThemeImage(file('huge.png', huge)), /too large/)
  await assert.rejects(readThemeImage(join(tmpdir(), 'no-such-theme-image.png')))
})

test('an image no theme uses goes an hour after it was kept; one a kept theme uses stays', async (t) => {
  const { root, appearance, file, later } = setup(t)
  const images = join(root, 'client/theme-images')
  const unused = appearance.keepImage(await readThemeImage(file('a.png', PIXEL)))
  const used = appearance.keepImage(await readThemeImage(file('b.png', Buffer.concat([PIXEL, Buffer.from([0])]))))
  appearance.set(GREEN, 'Kept', undefined, { backdrop: { image: used.id } })
  assert.equal(readdirSync(images).length, 2, 'within the hour both stay')

  later(HOUR + 1000)
  appearance.set(GREEN, 'Plain')

  assert.equal(existsSync(join(images, `${unused.id}.png`)), false)
  assert.equal(existsSync(join(images, `${used.id}.png`)), true, 'the kept theme still uses it')
})
