import { ANIMATION_IDLE, MAIN_SETTINGS_KEYS, readBackgroundBlur, readDictationScreenCapture, readSoundQuietHours, validAnimationIdleSeconds } from '#shared/protocol/ui-settings.ts'
import { readFlow } from '#shared/review/layout.ts'
import { petLibrary } from '../../avatar/custom-pet.ts'
import { petOr } from '../../avatar/pets.ts'
import { readLook } from '../review/state/look.ts'
import { clampAgents } from '../work/agents-at-once.ts'
import { AGENTS, BUDGET, OPEN_BY_DEFAULT, stepBudget, stepOpacity } from './rules.ts'
import { readToolColors } from './tool-colors.ts'
import { readWorkingVerbs } from './working-verbs.ts'

function oneOf<const T extends string>(value: unknown, initial: T, ...choices: T[]): T {
  return choices.includes(value as T) ? value as T : initial
}
const bool = (value: unknown, initial: boolean) => typeof value === 'boolean' ? value : initial

/** Decode the editable file and the old window cache through the same boundary. Never spread either onto a store. */
export function readFilePreferences(value: Record<string, unknown>) {
  const customPets = petLibrary(value.customPets)
  const blocks = value.openByDefault && typeof value.openByDefault === 'object' ? value.openByDefault as Record<string, unknown> : {}
  const openByDefault = { ...OPEN_BY_DEFAULT }
  for (const key of Object.keys(openByDefault) as (keyof typeof openByDefault)[]) openByDefault[key] = blocks[key] === true
  return {
    movement: oneOf(value.movement, 'system', 'lively', 'still'),
    animationIdleSeconds: validAnimationIdleSeconds(value.animationIdleSeconds) ? value.animationIdleSeconds : ANIMATION_IDLE.initial,
    sound: bool(value.sound, false), soundStyle: oneOf(value.soundStyle, 'basic', 'lively'),
    soundQuietHours: readSoundQuietHours(value.soundQuietHours),
    dictationScreenCapture: readDictationScreenCapture(value.dictationScreenCapture),
    messageReveal: oneOf(value.messageReveal, 'natural', 'blocks'),
    typeFace: oneOf(value.typeFace, 'space-grotesk', 'inter', 'geist', 'dm-sans', 'figtree'),
    fontSize: oneOf(value.fontSize, 'default', 'small', 'large', 'extra-large'),
    pet: petOr(value.pet, customPets), customPets,
    agents: typeof value.agents === 'number' && Number.isFinite(value.agents) ? clampAgents(value.agents, AGENTS.max) : AGENTS.initial,
    dailyTokens: typeof value.dailyTokens === 'number' && Number.isFinite(value.dailyTokens) ? stepBudget(value.dailyTokens, 0) : BUDGET.initial,
    usageEvents: bool(value.usageEvents, true), feedback: bool(value.feedback, true),
    screensOutOfMenu: Array.isArray(value.screensOutOfMenu) ? value.screensOutOfMenu.filter((id): id is string => typeof id === 'string') : [],
    backgroundOpacity: stepOpacity(typeof value.backgroundOpacity === 'number' ? value.backgroundOpacity : 1, 0),
    backgroundBlur: readBackgroundBlur(value.backgroundBlur),
    openByDefault,
    reviewView: readLook(value.reviewView), reviewGraphFlow: readFlow(value.reviewGraphFlow),
    workingVerbs: readWorkingVerbs(value.workingVerbs), toolColors: readToolColors(value.toolColors),
  }
}

/** Store values have already crossed the validation boundary. This projection also keeps their stable references. */
export function pickFilePreferences(value: { [K in typeof MAIN_SETTINGS_KEYS[number]]: unknown }) {
  return Object.fromEntries(MAIN_SETTINGS_KEYS.map(key => [key, value[key]]))
}
