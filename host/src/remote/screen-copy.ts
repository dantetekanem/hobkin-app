/** What Bun does with pictures, as far as the host and its tests use it. Its own global types would also change the web client's. */
export interface BunPicture {
  resize(width: number, height?: number, options?: { withoutEnlargement?: boolean }): BunPicture
  png(): BunPicture
  jpeg(): BunPicture
  webp(options?: { quality?: number; lossless?: boolean }): BunPicture
  buffer(): Promise<Buffer>
  metadata(): Promise<{ width: number; height: number; format: string }>
}
declare const Bun: { Image: new (data: Uint8Array, options?: { maxPixels?: number }) => BunPicture }

/** Up to here a picture is through in about a second, and a copy would save little. */
const SMALL_BYTES = 300_000
/** The photos of today's cameras. A larger one would take too much of this Mac's memory at once. */
const MOST_PIXELS = 50_000_000

/**
 * A picture for the phone's screen: a WebP no wider than this, and never wider than the picture is. Of one that moves it is
 * the first frame. Null when the file itself does as well, or when this Mac cannot read it.
 */
export async function screenCopy(data: Uint8Array, width: number): Promise<Buffer | null> {
  if (data.length <= SMALL_BYTES) return null
  try {
    const copy = await new Bun.Image(data, { maxPixels: MOST_PIXELS }).resize(width, undefined, { withoutEnlargement: true }).webp({ quality: 80 }).buffer()
    return copy.length < data.length * 0.8 ? copy : null
  } catch {
    return null
  }
}
