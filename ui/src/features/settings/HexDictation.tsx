import { useEffect, useState } from 'react'
import { HEX_DESCRIPTION, HEX_DOWNLOAD, type HexState } from '#shared/protocol/setup.ts'
import { HexProgress } from '@/features/voice/HexProgress.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { runCommand, useHost } from '@/lib/host/index.ts'

const status: Record<HexState, string> = {
  unchecked: 'Checking this Mac…',
  missing: HEX_DOWNLOAD,
  installing: 'You can leave Settings while Hex installs.',
  failed: `Download failed. Retry to get the missing files. ${HEX_DOWNLOAD}`,
  ready: 'Ready. Dictate into a draft without sending it.',
}

/** Local dictation needs neither Gemini nor a microphone permission prompt to install. */
export function HexDictation() {
  const state = useHost(host => host.hex)
  const supported = state !== undefined
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!supported) return
    let active = true
    setError(null)
    void runCommand('setup.hex-status').catch(() => {
      if (active) setError('Could not check Hex. Try Check this Mac in Settings.')
    })
    return () => { active = false }
  }, [supported])

  if (!supported) return null
  const install = async () => {
    setSending(true)
    setError(null)
    try {
      await runCommand('setup.install-hex')
    } catch {
      setError('Could not start the download. Try again.')
    } finally {
      setSending(false)
    }
  }

  const offered = state === 'missing' || state === 'failed'
  return (
    <div data-settings-subblock="hex-dictation" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface p-4">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
        <div className="flex items-center gap-2 text-[13px] font-medium">
          Hex dictation
          <Kbd>⌃⌘V</Kbd>
        </div>
        {offered && <p className="text-[12px]">{HEX_DESCRIPTION}</p>}
        {state === 'installing' && <div className="text-[12px]"><HexProgress /></div>}
        <p className="text-[12px] text-muted-foreground" role="status">
          {error ?? status[state]}
        </p>
      </div>
      {offered && (
        <Button type="button" variant="outline" size="sm" data-stop="" disabled={sending} onClick={() => void install()}>
          {state === 'failed' ? 'Retry' : 'Install Hex'}
        </Button>
      )}
    </div>
  )
}
