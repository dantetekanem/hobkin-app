import assert from 'node:assert/strict'
import { test } from 'node:test'
import { imageSizeOf } from '../src/image-size.ts'
import type { BunPicture } from '../src/remote/screen-copy.ts'

declare const Bun: { Image: new (data: Uint8Array) => BunPicture }

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
/** A plain picture of this size. */
const picture = (width: number, height: number) => new Bun.Image(PNG).resize(width, height)

/** What a camera writes ahead of a photo it held another way, in either order of bytes. */
function held(way: number, isLittle: boolean): Buffer {
  const word = (value: number) => (isLittle ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff])
  const long = (value: number) => (isLittle ? [...word(value), 0, 0] : [0, 0, ...word(value)])
  const about = [...(isLittle ? [0x49, 0x49] : [0x4d, 0x4d]), ...word(42), ...long(8), ...word(2),
    // The maker's name first, and then the way it was held.
    ...word(0x010f), ...word(2), ...long(4), 0x41, 0x42, 0x43, 0, ...word(0x0112), ...word(3), ...long(1), ...word(way), 0, 0, ...long(0)]
  const words = Buffer.from([...Buffer.from('Exif\0\0', 'latin1'), ...about])
  return Buffer.concat([Buffer.from([0xff, 0xe1, (words.length + 2) >> 8, (words.length + 2) & 0xff]), words])
}

test('the size of a picture is read from its first bytes, whatever its kind', async () => {
  const gif = Buffer.from([...Buffer.from('GIF89a', 'latin1'), 0x40, 0x01, 0xf0, 0x00, 0, 0, 0])
  assert.deepEqual(imageSizeOf(gif), { width: 320, height: 240 })
  const made = [await picture(300, 70).png().buffer(), await picture(300, 70).webp({ quality: 80 }).buffer(), await picture(300, 70).webp({ lossless: true }).buffer()]
  for (const file of made) assert.deepEqual(imageSizeOf(file.subarray(0, 64)), { width: 300, height: 70 })
  // A WebP that moves, or has more to it, says the size of its page first.
  const page = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x02\0\0\0', 'latin1'), Buffer.from([0x37, 0x05, 0, 0xcf, 0x02, 0])])
  assert.deepEqual(imageSizeOf(page), { width: 1336, height: 720 })
})

test('a photo is as large as it looks, the right way up', async () => {
  const jpeg = await picture(300, 70).jpeg().buffer(), start = jpeg.subarray(0, 2), rest = jpeg.subarray(2)
  assert.deepEqual(imageSizeOf(jpeg), { width: 300, height: 70 })
  for (const isLittle of [true, false]) {
    assert.deepEqual(imageSizeOf(Buffer.concat([start, held(3, isLittle), rest])), { width: 300, height: 70 }, 'upside down')
    assert.deepEqual(imageSizeOf(Buffer.concat([start, held(6, isLittle), rest])), { width: 70, height: 300 }, 'on its side')
  }
})

test('bytes that end too early, and files that are no picture, have no size', async () => {
  const jpeg = await picture(300, 70).jpeg().buffer(), png = await picture(300, 70).png().buffer()
  for (const bytes of [jpeg.subarray(0, 40), png.subarray(0, 20), Buffer.from('%PDF-1.4'), Buffer.from('words'), Buffer.alloc(0), Buffer.from([0xff, 0xd8, 0xff, 0xd9]), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 1, 2])]) {
    assert.equal(imageSizeOf(bytes), null)
  }
})
