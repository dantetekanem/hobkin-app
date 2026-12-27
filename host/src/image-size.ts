import { imageTypeOf } from './image-type.ts'

export interface ImageSize {
  readonly width: number
  readonly height: number
}

/**
 * How large a PNG, JPEG, GIF or WebP is, the right way up, from its first bytes. Null for any other file, and when the
 * bytes end before they say it. Only a JPEG may need more than the first 30: its camera's notes come first.
 */
export function imageSizeOf(head: Uint8Array): ImageSize | null {
  const data = new DataView(head.buffer, head.byteOffset, head.byteLength)
  try {
    const size = sizeIn(data, imageTypeOf(head))
    return size && size.width > 0 && size.height > 0 ? size : null
  } catch (error) {
    if (error instanceof RangeError) return null // It wanted to read past the end.
    throw error
  }
}

function sizeIn(data: DataView, type: ReturnType<typeof imageTypeOf>): ImageSize | null {
  switch (type) {
    case 'image/png': return { width: data.getUint32(16), height: data.getUint32(20) }
    case 'image/gif': return { width: data.getUint16(6, true), height: data.getUint16(8, true) }
    case 'image/webp': return webpSize(data)
    case 'image/jpeg': return jpegSize(data)
    default: return null
  }
}

function webpSize(data: DataView): ImageSize | null {
  switch (data.getUint32(12)) {
    case 0x56503820: // "VP8 "
      return { width: data.getUint16(26, true) & 0x3fff, height: data.getUint16(28, true) & 0x3fff }
    case 0x5650384c: { // "VP8L"
      const bits = data.getUint32(21, true)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    case 0x56503858: { // "VP8X"
      const at = (place: number) => data.getUint16(place, true) + (data.getUint8(place + 2) << 16) + 1
      return { width: at(24), height: at(27) }
    }
    default: return null
  }
}

/** A JPEG is parts one after another, each with its kind and its length. The one that begins the picture has its size. */
function jpegSize(data: DataView): ImageSize | null {
  let isOnItsSide = false
  for (let at = 2; ; ) {
    if (data.getUint8(at) !== 0xff) return null
    const kind = data.getUint8(at + 1), length = data.getUint16(at + 2)
    if (kind === 0xff) { at += 1; continue }
    // The picture itself begins, or it is over.
    if (kind === 0xda || kind === 0xd9 || length < 2) return null
    if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) {
      const height = data.getUint16(at + 5), width = data.getUint16(at + 7)
      return isOnItsSide ? { width: height, height: width } : { width, height }
    }
    if (kind === 0xe1 && data.getUint32(at + 4) === 0x45786966) isOnItsSide = orientation(data, at + 10) > 4 // "Exif"
    at += 2 + length
  }
}

/** The way the camera was held, as its notes from here on say it: 1 to 8, and from 5 on the picture lies on its side. */
function orientation(data: DataView, start: number): number {
  const isLittle = data.getUint16(start) === 0x4949
  const notes = start + data.getUint32(start + 4, isLittle), count = data.getUint16(notes, isLittle)
  for (let i = 0; i < count; i++) {
    const note = notes + 2 + 12 * i
    if (data.getUint16(note, isLittle) === 0x0112) return data.getUint16(note + 8, isLittle)
  }
  return 1
}
