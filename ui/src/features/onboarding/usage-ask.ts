import { create } from 'zustand'
import type { Mood } from '../../avatar/moods.tsx'

/**
 * The setup's question about telemetry (025-onboarding), on the user's word of 2026-11-26: "Nothing until yes". A
 * new home sends and enrolls nothing until the person says yes here, a skipped setup leaves it off, and Settings can
 * turn it on later. Pure rules: `story.ts` asks it, and `Storyteller.tsx` keeps the answer through the host.
 */

/** The beat's id in the story. */
export const USAGE_BEAT = 'usage'

export const USAGE_MOOD: Mood = 'wink'

/** The disclosure stays visible alongside the choice rather than disappearing one click before it. */
export const USAGE_LINES: readonly string[] = ['Share telemetry with Hobkin’s developers?']
export const TELEMETRY_DEFAULT = 'Sharing is off by default.'
export const TELEMETRY_LOCAL = 'Hobkin saves telemetry on this Mac for you to review anytime.'
export const TELEMETRY_DATA = 'If you opt in, Hobkin shares feature usage, errors, task duration, token counts and costs. This excludes your messages, reports, name and file paths.'
export const USAGE_DETAIL = `${TELEMETRY_DEFAULT} ${TELEMETRY_LOCAL} ${TELEMETRY_DATA} You can change this in Settings.`

/** No sits where the person's eye lands first, so saying nothing is never a yes. */
export const USAGE_CHOICES = [
  { value: 'no', label: 'Don’t share', icon: 'private' },
  { value: 'yes', label: 'Share telemetry', icon: 'share' },
] as const

/** The answer a picked bubble gives: only yes sends anything. */
export const usageAnswer = (value: string): boolean => value === 'yes'

/** Only with a host to keep the answer: a browser tab on sample data has nowhere to keep it, so it is not asked. */
export const asksUsage = (facts: { host?: boolean }): boolean => facts.host === true

/** Settings can stay mounted behind setup. Invalidate its host observation only after a successful save. */
export const useUsageRevision = create(() => 0)

/** Runs `setup.telemetry`, as the window's `runCommand` does. */
export type KeepUsage = (name: 'setup.telemetry', args: { upload: boolean }) => Promise<{ upload: boolean }>

/**
 * Keeps the answer through the host, which makes it hobkin's own setting on the real home. Answers with what to say
 * when it could not, or null. The story goes on either way, and the setting is then as it was: off for a new home.
 */
export async function keepUsage(upload: boolean, run: KeepUsage): Promise<string | null> {
  try {
    await run('setup.telemetry', { upload })
    useUsageRevision.setState(revision => revision + 1)
    return null
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return `I couldn't save your telemetry preference: ${reason}`
  }
}
