import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { paletteProblems, type AppearanceRequest, type BuiltInTheme, type Palette } from '#shared/protocol/appearance.ts'
import { NORTHERN_LIGHTS_SCENE } from '#shared/protocol/northern-lights.ts'
import { STALE_THEME_SNAPSHOT, themeSnapshotText, type KeptTheme, type KeptThemes } from '#shared/protocol/theme-history.ts'
import { THEME_PARTS, THEME_PART_PROPERTIES } from '#shared/protocol/theme-parts.ts'
import { themeStyleScenes, type SceneReport, type SceneState } from '#shared/protocol/theme-scene.ts'
import { asThemeStyle, splitLineColors, themeStyleImages, themeStyleProblems, type ThemeStyle } from '#shared/protocol/theme-style.ts'
import { AppearanceFile, type ThemeImageType } from './appearance-file.ts'
import { decodeAppearanceStyle, encodeAppearanceStyle, type AppearanceStyle } from './appearance-style.ts'
import { builtInScene } from './theme-scene.ts'
import {
  NO_THEMES,
  decodeThemeHistory,
  encodeThemeHistory,
  forgetTheme,
  keepTheme,
  keptThemes,
  photoTheme,
  renameTheme,
  wearTheme,
  type ThemeHistory,
} from './theme-history.ts'

/** A readable palette for a request that does not use one. */
const NEUTRAL: Palette = { background: '#0e0f13', surface: '#17191f', text: '#f0ead6', muted: '#a8a291', accent: '#ffc940' }

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** How long an image or a scene no theme uses is kept, so one kept for a theme still being built is there when it is set. */
const UNUSED_GRACE_MS = 60 * 60 * 1000

const encodeThemeStyle = (style: ThemeStyle) => `${JSON.stringify(style, null, 2)}\n`

let cachedThemeGuide: string | null = null

/** How to build a theme (`theme-guide.md`), with the parts and properties its CSS may use filled in from the code. */
function themeGuide(): string {
  if (cachedThemeGuide !== null) return cachedThemeGuide
  const parts = Object.entries(THEME_PARTS).map(([name, { variants, description }]) => {
    const variantNames = variants ? ` (variants: ${Object.keys(variants).join(', ')})` : ''
    return `- \`${name}\`${variantNames}: ${description}`
  })
  const properties = THEME_PART_PROPERTIES.map((property) => `\`${property}\``)
  const guide = readFileSync(new URL('./theme-guide.md', import.meta.url), 'utf8')
  cachedThemeGuide = guide.replace('{{parts}}', parts.join('\n')).replace('{{properties}}', properties.join(', ')).trim()
  return cachedThemeGuide
}

/**
 * The theme hobkin last set for the app (#50), and every custom theme it made, kept newest first (020-settings).
 * With a canonical file, save before telling the window. Each request gets a new id, so a window that reconnects does
 * not apply one twice. The theme on now is `client/custom.css` (its colors and lines) and `client/custom-style.json`
 * (the rest of its look, 084-theme-styles); `client/themes.json` holds the kept ones, with their names,
 * `client/theme-images/` the images their backdrops use, and `client/theme-scenes/` the code of their scenes.
 */
export class Appearance {
  state: AppearanceRequest | null = null
  style: AppearanceStyle | null = null
  private history: ThemeHistory = NO_THEMES
  /** What the window last said of the scene of the theme on now. */
  private scene: SceneReport | null = null
  private cachedKept: { history: ThemeHistory; showing: boolean; value: KeptThemes } | null = null
  private readonly onChange: () => void
  private readonly file?: AppearanceFile
  private readonly log: (line: string) => void
  private readonly now: () => Date

  constructor({ onChange, file, log = () => {}, now = () => new Date() }: { onChange: () => void; file?: AppearanceFile; log?: (line: string) => void; now?: () => Date }) {
    this.onChange = onChange
    this.file = file
    this.log = log
    this.now = now
  }

  load(): boolean {
    const file = this.canonical()
    this.history = this.readHistory(file)
    const content = file.read({})
    if (content === null) return false
    const colors = decodeAppearanceStyle(content)
    const style = { ...colors, ...this.readThemeStyle(file, colors.palette) }
    // A theme saved before the list existed joins it, with the photo its file says.
    const theme = this.keep(style, {})
    const photo = file.readPhoto()
    if (photo !== (theme.photo ?? null)) this.commit(photoTheme(this.history, theme.id, photo))
    this.publish(style, theme.name, photo)
    return true
  }

  readStyle(): string | null {
    return this.canonical().read({})
  }

  replaceStyle(args: unknown): { ok: true; appearanceId: number } {
    const style = decodeAppearanceStyle(this.canonical().replace(args))
    // The theme child writes colors alone, so the theme it makes has no style.
    this.canonical().replaceThemeStyle(null)
    const theme = this.keep(style, {})
    const photo = this.wearPhoto(theme)
    return { ok: true, appearanceId: this.publish(style, theme.name, photo) }
  }

  /**
   * Throws in plain words when the text would not read or the style would not do, so hobkin can fix it and run it
   * again. `asked` is the user's own words for it. `requested` is the theme's style (084-theme-styles).
   */
  set(palette: Palette, name?: string, asked?: string, requested?: ThemeStyle): { ok: true } {
    const problems = paletteProblems(palette)
    if (problems.length) throw Error(`${problems.join(' ')} Choose colors that read and run it again.`)
    const styleProblems = requested === undefined ? [] : themeStyleProblems(requested, palette)
    if (styleProblems.length) throw Error(`${styleProblems.join(' ')} Fix the style and run it again.`)

    // The style's line colors go beside the five colors, where the theme has always kept its lines.
    const { style: themeStyle, border, borderStrong } = splitLineColors(requested)
    this.requireKept(themeStyle)

    const style = this.save({
      palette,
      ...(border ? { border } : {}),
      ...(borderStrong ? { borderStrong } : {}),
      ...(themeStyle ? { themeStyle } : {}),
    })
    const theme = this.keep(style, { name, asked })
    const photo = this.wearPhoto(theme)
    this.publish(style, theme.name, photo)
    return { ok: true }
  }

  /** The kept custom themes, newest first, which one was shown last and whether it is on now. */
  kept(): KeptThemes {
    const showing = this.showing()
    if (this.cachedKept && this.cachedKept.history === this.history && this.cachedKept.showing === showing) {
      return this.cachedKept.value
    }
    const value = keptThemes(this.history, showing)
    this.cachedKept = { history: this.history, showing, value }
    return value
  }

  /** The optional guard is checked in the synchronous canonical transaction, not in the UI before its async call. */
  private assertSnapshot(expected?: string): void {
    if (expected === undefined) return // legacy native controls
    const appearance = this.state && { ...this.state, border: this.style?.border, borderStrong: this.style?.borderStrong }
    const revision = createHash('sha256').update(themeSnapshotText(this.kept(), appearance)).digest('hex')
    if (revision !== expected) throw Error(STALE_THEME_SNAPSHOT)
  }

  /** Puts a kept theme back on, with its name and photo. It stays where it is in the list. */
  pick(id: string, expected?: string): { ok: true } {
    this.assertSnapshot(expected)
    const { history, theme } = wearTheme(this.history, id)
    const style = this.save({
      palette: theme.palette,
      ...(theme.border ? { border: theme.border } : {}),
      ...(theme.borderStrong ? { borderStrong: theme.borderStrong } : {}),
      ...(theme.style ? { themeStyle: theme.style } : {}),
    })
    this.commit(history)
    const photo = this.wearPhoto(theme)
    this.publish(style, theme.name, photo)
    return { ok: true }
  }

  /** Renames a kept theme. Renaming the one on now changes the title the window shows. */
  rename(id: string, name: string, expected?: string): { ok: true } {
    this.assertSnapshot(expected)
    this.commit(renameTheme(this.history, id, name))
    const theme = this.history.themes.find((kept) => kept.id === id)!
    if (this.style && this.showing() && this.history.worn === id) this.publish(this.style, theme.name)
    else this.onChange()
    return { ok: true }
  }

  /** Removes a kept theme. The one on now is refused, so the window never loses what it shows. */
  remove(id: string, expected?: string): { ok: true } {
    this.assertSnapshot(expected)
    this.commit(forgetTheme(this.history, id, { showing: this.showing() }))
    this.onChange()
    return { ok: true }
  }

  /** Selects an application-owned raster, never a path or URL; the palette-only child cannot call this. The photo belongs to the theme on now. */
  photo(id: 'milky-way' | null): { ok: true } {
    if (id !== null && id !== 'milky-way') throw new Error('Only the bundled Milky Way photo or null is accepted.')
    if (!this.style || this.state?.use) throw new Error('Choose a custom theme before selecting its photo.')
    if (!this.file) throw new Error('Canonical appearance file is not configured.')
    this.file.replacePhoto(id)
    if (this.history.worn) this.commit(photoTheme(this.history, this.history.worn, id))
    this.publish(this.style, this.state?.name, id)
    return { ok: true }
  }

  /**
   * Keeps an image the user gave for a theme (`readThemeImage` read it), and answers its id for `backdrop.image`. An
   * image no theme uses goes an hour after it was kept.
   */
  keepImage({ type, bytes }: { type: ThemeImageType; bytes: Uint8Array }): { id: string; type: ThemeImageType; bytes: number } {
    const id = this.canonical().writeImage(bytes, type)
    this.pruneUnused()
    return { id, type, bytes: bytes.length }
  }

  /** A kept image for the window to draw, as base64. */
  imageData(id: string): { id: string; type: ThemeImageType; data: string } {
    const image = this.canonical().readImage(id)
    if (!image) throw Error(`No theme image has the id ${id}.`)
    return { id, type: image.type, data: image.bytes.toString('base64') }
  }

  /** Keeps a scene's code for a theme (`readThemeScene` read it), and answers its id for `scene.code`. As an image, it goes an hour later when no theme uses it. */
  keepScene(code: string): { id: string; bytes: number } {
    const id = this.canonical().writeScene(code)
    this.pruneUnused()
    return { id, bytes: Buffer.byteLength(code, 'utf8') }
  }

  /** A scene's code: one of the app's own or a kept one. */
  sceneCode(id: string): { id: string; code: string } {
    const code = builtInScene(id) ?? this.canonical().readScene(id)
    if (code === null) throw Error(`No theme scene has the id ${id}.`)
    return { id, code }
  }

  /** The window says what became of a scene. One about a scene that is not on is late, and changes nothing. */
  sceneReport(report: SceneReport): { ok: true } {
    if (report.id === this.sceneOn()) this.scene = report
    return { ok: true }
  }

  /** What became of the scene of the theme on now, or null when it has none. */
  sceneState(): SceneState {
    const id = this.sceneOn()
    if (!id) return null
    if (!this.scene) return { id, state: 'waiting', words: 'The window has not said yet. Look again in a few seconds.' }
    return { id, state: this.scene.drawing ? 'drawing' : 'stopped', words: this.scene.words ?? null }
  }

  private sceneOn(): string | null {
    if (this.state?.use) return this.state.use === 'northern-lights' ? NORTHERN_LIGHTS_SCENE : null
    return themeStyleScenes(this.style?.themeStyle)[0] ?? null
  }

  /** How to build a theme, for hobkin to read before it does. */
  guide(): { guide: string } {
    return { guide: themeGuide() }
  }

  /**
   * Puts the app back on a built-in theme, and a restart keeps it there. The custom theme stays in the kept list, so
   * choosing Custom brings it back. The palette sent along is ignored by the window.
   */
  use(theme: BuiltInTheme, expected?: string): { ok: true } {
    this.assertSnapshot(expected)
    const palette = this.style?.palette ?? NEUTRAL
    this.file?.remove()
    this.style = null
    this.scene = null
    this.state = { id: Math.max(Date.now(), (this.state?.id ?? 0) + 1), name: null, palette, use: theme }
    this.onChange()
    return { ok: true }
  }

  private canonical(): AppearanceFile {
    if (!this.file) throw new Error('Canonical appearance file is not configured.')
    return this.file
  }

  /**
   * Saves the theme on now, before the window hears of it: its colors and lines in `custom.css`, the rest of its look in
   * `custom-style.json`, or no style file when it has none. Answers it as saved.
   */
  private save({ themeStyle, ...colors }: AppearanceStyle): AppearanceStyle {
    const content = encodeAppearanceStyle(colors)
    let saved: AppearanceStyle
    if (this.file) {
      const written = this.file.replace({ content })
      saved = written === content ? colors : decodeAppearanceStyle(written)
    } else {
      saved = colors
    }
    this.file?.replaceThemeStyle(themeStyle ? encodeThemeStyle(themeStyle) : null)
    return themeStyle ? { ...saved, themeStyle } : saved
  }

  /** The images and the scene a style uses must be kept already: the window reads them from here. */
  private requireKept(style: ThemeStyle | null): void {
    for (const id of themeStyleImages(style)) {
      if (!this.file?.hasImage(id)) throw Error(`No theme image has the id ${id}. Keep the image with appearance.image first.`)
    }
    for (const id of themeStyleScenes(style)) {
      if (builtInScene(id) === null && !this.file?.readScene(id)) throw Error(`No theme scene has the id ${id}. Keep its code with appearance.scene first.`)
    }
  }

  /** A custom theme is on: the last one shown, not a built-in. */
  private showing(): boolean {
    return this.style !== null && this.state !== null && !this.state.use
  }

  /** The style of the theme on now from its file, when it has one that still fits its colors. One that does not is said, and the theme shows without it. */
  private readThemeStyle(file: AppearanceFile, palette: Palette): { themeStyle?: ThemeStyle } {
    try {
      const text = file.readThemeStyle()
      if (text === null) return {}
      const themeStyle = asThemeStyle(JSON.parse(text), palette)
      if (themeStyle) return { themeStyle }
      this.log('The custom theme\'s style no longer fits it, so the theme shows without it.')
    } catch (error) {
      this.log(`Could not read the custom theme's style, so the theme shows without it: ${reason(error)}`)
    }
    return {}
  }

  /** The kept list from its file. One that cannot be read is said, and the list starts again rather than stop the theme. */
  private readHistory(file: AppearanceFile): ThemeHistory {
    try {
      const text = file.readThemes()
      return text === null ? NO_THEMES : decodeThemeHistory(text)
    } catch (error) {
      // A home not made yet has no list either, and nothing to say about it.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`Could not read the kept themes, so their list starts again: ${reason(error)}`)
      return NO_THEMES
    }
  }

  private newId(): string {
    for (;;) {
      const id = randomUUID().slice(0, 8)
      if (!this.history.themes.some((theme) => theme.id === id)) return id
    }
  }

  private keep(style: AppearanceStyle, made: { name?: string; asked?: string }): KeptTheme {
    const { history, theme } = keepTheme(this.history, style, { id: this.newId(), at: this.now().toISOString(), ...made })
    this.commit(history)
    return theme
  }

  /** Holds the new list and saves it when it changed. A list that cannot be saved is said, and the theme still shows. */
  private commit(history: ThemeHistory): void {
    const before = this.history
    this.history = history
    if (!this.file) return
    const content = encodeThemeHistory(history)
    if (content === encodeThemeHistory(before)) return
    try {
      this.file.replaceThemes(content)
    } catch (error) {
      this.log(`Could not save the kept themes: ${reason(error)}`)
    }
    this.pruneUnused()
  }

  /** Deletes the kept images and scenes no theme uses, once nothing has used them for an hour. One that cannot go is said, never thrown. */
  private pruneUnused(): void {
    if (!this.file) return
    const styles = [...this.history.themes.map((theme) => theme.style), this.style?.themeStyle]
    const images = new Set(styles.flatMap(themeStyleImages))
    const scenes = new Set(styles.flatMap(themeStyleScenes))
    const keptBefore = this.now().getTime() - UNUSED_GRACE_MS
    try {
      for (const { id, at } of this.file.listImages()) {
        if (!images.has(id) && at < keptBefore) this.file.removeImage(id)
      }
      for (const { id, at } of this.file.listScenes()) {
        if (!scenes.has(id) && at < keptBefore) this.file.removeScene(id)
      }
    } catch (error) {
      this.log(`Could not tidy the theme images and scenes: ${reason(error)}`)
    }
  }

  /** The photo file follows the theme put on: its own photo, or none. */
  private wearPhoto(theme: KeptTheme): 'milky-way' | null | undefined {
    if (!this.file) return undefined
    const photo = theme.photo ?? null
    if (this.file.readPhoto() !== photo) this.file.replacePhoto(photo)
    return photo
  }

  private publish(style: AppearanceStyle, name?: string | null, knownPhoto?: 'milky-way' | null): number {
    const photo = knownPhoto !== undefined ? knownPhoto : this.file?.readPhoto()
    if (themeStyleScenes(style.themeStyle)[0] !== this.sceneOn()) this.scene = null
    this.style = style
    this.state = {
      id: Math.max(Date.now(), (this.state?.id ?? 0) + 1),
      name: name?.trim() || null,
      palette: style.palette,
      ...(photo ? { background: { kind: 'photo', id: photo } as const } : {}),
      ...(style.themeStyle ? { style: style.themeStyle } : {}),
    }
    const id = this.state.id
    this.onChange()
    return id
  }
}
