import { create } from 'zustand'
import { readBackgroundBlur, readDictationScreenCapture, readSoundQuietHours, validAnimationIdleSeconds, validBackgroundBlur, type BackgroundBlur, type DictationScreenCaptureSettings, type SoundQuietHours } from '#shared/protocol/ui-settings.ts'
import { syncScreenCaptureCleanupMinutes } from '../voice/screen-capture.ts'
import { pickFilePreferences, readFilePreferences } from './file-preferences.ts'
import { persist } from 'zustand/middleware'
import type { AppearanceRequest, Background, BorderColors, BuiltInTheme } from '#shared/protocol/appearance.ts'
import { asThemeStyle, type ThemeStyle } from '#shared/protocol/theme-style.ts'
import { readFlow, type GraphFlow } from '#shared/review/layout.ts'
import type { StoreApi } from 'zustand/vanilla'
import type { HostState } from '../../lib/host/state.ts'
import { parsePetDesign, petKey, PET_LIMIT, type PetDesign } from '../../avatar/custom-pet.ts'
import { petOr, type PetChoice } from '../../avatar/pets.ts'
import { clampAgents } from '../work/agents-at-once.ts'
import { AGENTS, OPEN_BY_DEFAULT, adjustedPalette, migrateSettings, receiveAppearance, stepBudget, stepOpacity, themeRequestText, type BlockKind, type Palette } from './rules.ts'
import { readLook, type ReviewLook } from '../review/state/look.ts'
import { isToolColor, toolColorKey, validToolName, type ToolColors } from './tool-colors.ts'
import { DEFAULT_WORKING_VERBS, readWorkingVerbs, type WorkingAction, type WorkingVerbs } from './working-verbs.ts'

/** Lively keeps faces moving all the time, even when the Mac asks for less. System moves a face when its mood changes. Still never moves. */
export type Movement = 'lively' | 'system' | 'still'
export type MessageReveal = 'natural' | 'blocks'
export type SoundStyle = 'basic' | 'lively'

/** The face for reading text. Headings, labels and the wordmark stay in Space Grotesk. */
export type TypeFace = 'space-grotesk' | 'inter' | 'geist' | 'dm-sans' | 'figtree'

export type FontSize = 'small' | 'default' | 'large' | 'extra-large'

/** Main hobkin's chat (chat-store.ts). Custom's request goes through it as a message the user sent. */
interface MainChat {
  getState: () => { send: (text: string) => Promise<boolean>; problem: string | null }
}

interface SettingsState extends BorderColors {
  movement: Movement
  animationIdleSeconds: number
  /**
   * hobkin's little sounds as it talks and hops, and its chime for a notification (features/sound). Off until the user
   * turns it on. Settings saved before this was kept load with it off, as the store fills in what a saved state lacks.
   */
  sound: boolean
  soundStyle: SoundStyle
  soundQuietHours: SoundQuietHours
  dictationScreenCapture: DictationScreenCaptureSettings
  messageReveal: MessageReveal
  typeFace: TypeFace
  fontSize: FontSize
  /** The pet hobkin is drawn as (spec 047). Settings saved before the pets load with Ears, as the store fills in what a saved state lacks. */
  pet: PetChoice
  customPets: PetDesign[]
  wearPet: (design: PetDesign) => boolean
  removePet: (id: string) => void
  /** hobkin's own settings. Sample values until the host supplies hobkin's (020-settings, S5). */
  agents: number
  dailyTokens: number
  usageEvents: boolean
  feedback: boolean
  /** The integrations' screens the user took out of the menu, by id. Each one's switch is on its card in Integrations (024-github). */
  screensOutOfMenu: readonly string[]
  /** How much of the backgrounds and cards shows, 0.1 to 1. Text, icons and the focus ring stay solid (app/theme.ts). */
  backgroundOpacity: number
  /** How far the desktop behind a translucent window is blurred in points (0, 6, 12, or 20). Disabled when solid. */
  backgroundBlur: BackgroundBlur
  /**
   * Which kinds of an agent's tool blocks are open when they arrive (agent-activity/blocks.ts). Settings saved before
   * this was kept load with the default, as the store fills in what a saved state lacks.
   */
  openByDefault: Record<BlockKind, boolean>
  /**
   * The look a review opens in (spec 071): Graph, or Code, the change as a diff file by file. Graph for a new
   * installation and for settings saved before the choice, as the store fills in what a saved state lacks.
   */
  reviewView: ReviewLook
  /**
   * Which way a review's graph reads (spec 006): left to right, or top to bottom. Left to right for a new installation
   * and for settings saved before the choice. An open review takes a new choice at once.
   */
  reviewGraphFlow: GraphFlow
  /** The custom theme's colors. Kept while a built-in theme is chosen, so choosing Custom again brings them back. */
  palette: Palette | null
  /**
   * The verbs the working line over a talk box says while an agent thinks, runs a command or works, as the user wrote them,
   * one a line (working-verbs.ts). Settings saved before this was kept load with the default lists.
   */
  workingVerbs: WorkingVerbs
  setWorkingVerbs: (action: WorkingAction, text: string) => void
  resetWorkingVerbs: () => void
  /** Name colors the user explicitly picked, independent of the active theme. */
  toolColors: ToolColors
  setToolColor: (name: string, color: string) => void
  resetToolColor: (name: string) => void
  resetToolColors: () => void
  /** The custom theme's backdrop behind the window, or null for the flat palette background (app/theme.ts). */
  background: Background | null
  /** What the active custom theme is called (e.g. "Grand Line Sunshine"), or null for an unnamed one. */
  themeName: string | null
  /** The custom theme's look beyond its colors (084-theme-styles), kept so a restart opens in its fonts and shapes at once. */
  themeStyle: ThemeStyle | null
  /** The custom theme is the one showing. `hobkin-theme` keeps the light or dark under it for the first paint. */
  customTheme: boolean
  appearanceId: number
  appearanceHome: string | null
  /** A built-in theme hobkin asked for, until the theme code has shown it. Not kept across reloads. */
  requestedTheme: BuiltInTheme | null
  /** A Custom request is on its way to main hobkin. */
  themeSending: boolean
  /** What happened to the last Custom request: sent, or why not. Not kept across reloads. */
  themeNote: string | null
  /** Asks main hobkin to build a theme, as a chat message the user sent, leaving the composer's draft alone. True once hobkin took it. */
  ask: (text: string, chat: MainChat, host: { getState: () => Pick<HostState, 'link'> }) => Promise<boolean>
  receive: (appearance: AppearanceRequest) => void

  setMovement: (movement: Movement) => void
  setAnimationIdleSeconds: (seconds: number) => void
  setSound: (on: boolean) => void
  setSoundStyle: (style: SoundStyle) => void
  setSoundQuietHours: (patch: Partial<SoundQuietHours>) => void
  setDictationScreenCapture: (patch: Partial<DictationScreenCaptureSettings>) => void
  setMessageReveal: (mode: MessageReveal) => void
  setTypeFace: (typeFace: TypeFace) => void
  setFontSize: (fontSize: FontSize) => void
  setPet: (pet: PetChoice) => void
  /** The number the sample agents follow with no host, and the one kept for when there is none. */
  setAgents: (agents: number) => void
  setDailyTokens: (tokens: number) => void
  changeDailyTokens: (delta: -1 | 1) => void
  setUsageEvents: (on: boolean) => void
  setFeedback: (on: boolean) => void
  /** Puts an integration's screen in the menu or takes it out. It stays reachable from its card and the spotlight. */
  setScreenInMenu: (id: string, inMenu: boolean) => void
  setBackgroundOpacity: (opacity: number) => void
  changeBackgroundOpacity: (delta: -1 | 1) => void
  setBackgroundBlur: (blur: BackgroundBlur) => void
  setOpenByDefault: (kind: BlockKind, open: boolean) => void
  setReviewView: (look: ReviewLook) => void
  setReviewGraphFlow: (flow: GraphFlow) => void
  /** Refuses a palette whose text would not read, and keeps the last one that does. */
  setPalette: (palette: Palette) => void
  setCustomTheme: (on: boolean) => void
}

/** Canonical receipts outrank the first-paint cache; an unchanged reconnect preserves the user's built-in choice. */
export function watchAppearance(host: Pick<StoreApi<HostState>, 'getState' | 'subscribe'>): () => void {
  let epoch: number | undefined
  const receive = () => {
    const source = host.getState()
    const appearance = source.appearance
    const state = useSettings.getState()
    if (!appearance) {
      if (source.home !== null && state.appearanceHome !== source.home) {
        useSettings.setState({
          appearanceHome: source.home,
          appearanceId: 0,
          palette: null,
          background: null,
          themeName: null,
          border: undefined,
          borderStrong: undefined,
          themeStyle: null,
          customTheme: false,
        })
        epoch = source.epoch
      }
      return
    }
    const baseline = state.appearanceHome !== source.home || (epoch !== source.epoch && appearance.id !== state.appearanceId) ? 0 : state.appearanceId
    const next = receiveAppearance({ appearanceId: baseline }, appearance)
    if (next) useSettings.setState({ ...next, appearanceHome: source.home })
    if (next || appearance.id === state.appearanceId) epoch = source.epoch
  }
  const unsubscribe = host.subscribe(receive)
  receive()
  return unsubscribe
}

/** Settings saved before the menu kept a list: the one switch it had, for GitHub, becomes that screen in the list. */
function outOfMenuFrom(saved: Record<string, unknown>): Record<string, unknown> {
  const { showGitHubInMenu, ...rest } = saved
  if (Array.isArray(rest.screensOutOfMenu)) return rest
  return { ...rest, screensOutOfMenu: showGitHubInMenu === false ? ['github'] : [] }
}

export const useSettings = create<SettingsState>()(
  persist(
    (set, get) => ({
      ...readFilePreferences({}),
      removePet: (id) => set(state => ({ customPets: state.customPets.filter(p => p.id !== id), pet: state.pet === `custom:${id}` ? 'none' : state.pet })),
      wearPet: (input) => {
        const design = parsePetDesign(input)
        if (!design) return false
        const others = get().customPets.filter(p => p.id !== design.id)
        if (others.length >= PET_LIMIT) return false
        set({ pet: petKey(design), customPets: [...others, design] })
        return true
      },
      palette: null,
      setWorkingVerbs: (action, text) => set((state) => ({ workingVerbs: readWorkingVerbs({ ...state.workingVerbs, [action]: text }) })),
      resetWorkingVerbs: () => set({ workingVerbs: DEFAULT_WORKING_VERBS }),
      setToolColor: (name, color) => {
        const key = toolColorKey(name)
        if (validToolName(key) && isToolColor(color)) set(state => ({ toolColors: { ...state.toolColors, [key]: color.toLowerCase() } }))
      },
      resetToolColor: (name) => set(state => ({ toolColors: Object.fromEntries(Object.entries(state.toolColors).filter(([key]) => key !== toolColorKey(name))) })),
      resetToolColors: () => set({ toolColors: {} }),
      background: null,
      themeName: null,
      themeStyle: null,
      customTheme: false,
      appearanceId: 0,
      appearanceHome: null,
      requestedTheme: null,
      themeSending: false,
      themeNote: null,
      ask: async (text, chat, host) => {
        if (get().themeSending || !text.trim()) return false
        if (host.getState().link !== 'open') {
          set({ themeNote: 'Not sent. Connect to hobkin first.' })
          return false
        }

        set({ themeSending: true, themeNote: null })
        const sent = await chat.getState().send(themeRequestText(text))

        set({
          themeSending: false,
          themeNote: sent ? 'Sent to hobkin.' : (chat.getState().problem ?? 'Not sent. Try again.'),
        })
        return sent
      },
      receive: (appearance) => {
        const next = receiveAppearance(get(), appearance)
        if (next) set(next)
      },

      setMovement: (movement) => set({ movement }),
      setAnimationIdleSeconds: (animationIdleSeconds) => {
        if (validAnimationIdleSeconds(animationIdleSeconds)) set({ animationIdleSeconds })
      },
      setSound: (sound) => set({ sound }),
      setSoundStyle: (soundStyle) => set({ soundStyle }),
      setSoundQuietHours: (patch) => set((state) => ({ soundQuietHours: readSoundQuietHours({ ...state.soundQuietHours, ...patch }) })),
      setDictationScreenCapture: (patch) => set((state) => {
        const next = readDictationScreenCapture({ ...state.dictationScreenCapture, ...patch })
        syncScreenCaptureCleanupMinutes(next.cleanupMinutes)
        return { dictationScreenCapture: next }
      }),
      setMessageReveal: (messageReveal) => set({ messageReveal }),
      setTypeFace: (typeFace) => set({ typeFace }),
      setFontSize: (fontSize) => set({ fontSize }),
      setPet: (pet) => set({ pet: petOr(pet, get().customPets) }),
      setAgents: (agents) => set({ agents: clampAgents(agents, AGENTS.max) }),
      setDailyTokens: (tokens) => set({ dailyTokens: stepBudget(tokens, 0) }),
      changeDailyTokens: (delta) => set({ dailyTokens: stepBudget(get().dailyTokens, delta) }),
      setUsageEvents: (usageEvents) => set({ usageEvents }),
      setFeedback: (feedback) => set({ feedback }),
      setScreenInMenu: (id, inMenu) => set({ screensOutOfMenu: [...get().screensOutOfMenu.filter((out) => out !== id), ...(inMenu ? [] : [id])] }),
      setBackgroundOpacity: (opacity) => set({ backgroundOpacity: stepOpacity(opacity, 0) }),
      changeBackgroundOpacity: (delta) => set({ backgroundOpacity: stepOpacity(get().backgroundOpacity, delta) }),
      setBackgroundBlur: (blur) => set({ backgroundBlur: validBackgroundBlur(blur) ? blur : readBackgroundBlur(blur) }),
      setOpenByDefault: (kind, open) => set({ openByDefault: { ...OPEN_BY_DEFAULT, ...get().openByDefault, [kind]: open } }),
      setReviewView: (reviewView) => set({ reviewView: readLook(reviewView) }),
      setReviewGraphFlow: (flow) => set({ reviewGraphFlow: readFlow(flow) }),
      setPalette: (palette) => set({ palette: adjustedPalette(palette) ?? get().palette }),
      setCustomTheme: (on) => set({ customTheme: on && get().palette !== null }),
    }),
    {
      name: 'hobkin-client-settings',
      // Version 4 drops the tracked theme ask: Custom's request is a chat message to main hobkin.
      // Version 5 closes code changes: older saves kept the old default, open, as if it had been chosen.
      // Version 6 keeps the screens out of the menu as a list: a saved "GitHub is not in the menu" becomes that screen in it.
      version: 6,
      migrate: (saved, from) => outOfMenuFrom(migrateSettings(saved, from)),
      // Storage can hold anything: a look it does not know opens reviews in Graph, and a flow it does not know reads left to right.
      merge: (saved, current) => {
        const kept = (saved ?? {}) as Record<string, unknown>
        // Appearance is a first-paint cache of the canonical host files, not a second editable theme.
        const theme = migrateSettings(kept, 6)
        const palette = adjustedPalette(theme.palette)
        return {
          ...current, ...readFilePreferences(kept), palette,
          themeStyle: asThemeStyle(kept.themeStyle, palette),
          background: theme.background as Background | null,
          themeName: theme.themeName as string | null,
          border: theme.border as string | undefined, borderStrong: theme.borderStrong as string | undefined,
          customTheme: theme.customTheme === true,
          appearanceId: Number.isSafeInteger(kept.appearanceId) ? kept.appearanceId as number : 0,
          appearanceHome: typeof kept.appearanceHome === 'string' ? kept.appearanceHome : null,
        }
      },
      partialize: (state) => ({
        ...pickFilePreferences(state),
        palette: state.palette, background: state.background, themeName: state.themeName, themeStyle: state.themeStyle,
        border: state.border, borderStrong: state.borderStrong, customTheme: state.customTheme,
        appearanceId: state.appearanceId, appearanceHome: state.appearanceHome,
      }),
    },
  ),
)

/** Whether an integration's screen is in the menu, and how to put it in or take it out: what the switch on its card in Integrations uses. */
export function useScreenInMenu(id: string): [boolean, (inMenu: boolean) => void] {
  const out = useSettings((settings) => settings.screensOutOfMenu.includes(id))
  const set = useSettings((settings) => settings.setScreenInMenu)
  return [!out, (inMenu) => set(id, inMenu)]
}

// Keep native macOS dictation capture cleanup retention aligned with persisted settings across startup and file sync.
let lastSyncedCleanup = useSettings.getState().dictationScreenCapture.cleanupMinutes
syncScreenCaptureCleanupMinutes(lastSyncedCleanup)
useSettings.subscribe((state) => {
  const minutes = state.dictationScreenCapture.cleanupMinutes
  if (minutes !== lastSyncedCleanup) {
    lastSyncedCleanup = minutes
    syncScreenCaptureCleanupMinutes(minutes)
  }
})
