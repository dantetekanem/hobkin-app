import { useEffect, useState } from 'react'
import { TELEMETRY_DATA, TELEMETRY_DEFAULT, TELEMETRY_LOCAL, useUsageRevision } from '../onboarding/usage-ask.ts'
import type { UsageUpload } from '#shared/protocol/setup.ts'
import { runCommand, useHasHost } from '@/lib/host/index.ts'

/**
 * Settings' telemetry switch (020-settings, 025-onboarding). On the real home, through a live host, it is Hobkin's
 * own upload setting: on is a yes, and the next pass enrolls; off forgets what waited. Anywhere else it stays in this
 * window, as it always did, and says so.
 */

const LOCAL_ONLY = 'This setting only applies to this window. It can’t turn telemetry sharing on or off.'
const UNKNOWN = 'Hobkin hasn’t confirmed your sharing setting. Changes here only apply to this window.'

export interface UsageSwitch {
  checked: boolean
  /** The switch changes Hobkin's own setting through the host. */
  onHost: boolean
  says: string
}

/** The switch as it shows: Hobkin's setting where the host keeps it, and otherwise the window's own, which says so. */
export function usageSwitch(host: UsageUpload | null, local: boolean): UsageSwitch {
  if (!host?.saves) return { checked: local, onHost: false, says: `${host ? LOCAL_ONLY : UNKNOWN} ${TELEMETRY_DEFAULT} ${TELEMETRY_LOCAL}` }
  const status = host.upload
    ? 'Sharing is on. This gives permission to send telemetry, but doesn’t confirm delivery.'
    : 'Sharing is off (the default).'
  return { checked: host.upload, onHost: true, says: `${status} ${TELEMETRY_LOCAL} See recent usage in Nerd stats. ${TELEMETRY_DATA}` }
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Hobkin's upload setting as the host says it, null without a host or from one that does not say, and the way to change it. */
export function useUsageUpload() {
  const hasHost = useHasHost()
  const revision = useUsageRevision()
  const [host, setHost] = useState<UsageUpload | null>(null)
  const [trouble, setTrouble] = useState<string | null>(null)

  useEffect(() => {
    if (!hasHost) {
      setHost(null)
      return
    }
    let current = true
    runCommand('usage.read').then(
      (read) => {
        if (current) setHost(read)
      },
      () => {
        if (current) setHost(null)
      },
    )
    return () => {
      current = false
    }
  }, [hasHost, revision])

  const apply = async (upload: boolean) => {
    try {
      setHost(await runCommand('usage.apply', { upload }))
      setTrouble(null)
    } catch (error) {
      setTrouble(`I could not change it: ${reasonOf(error)}`)
    }
  }

  return { host, trouble, apply }
}
