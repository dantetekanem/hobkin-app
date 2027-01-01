import { microphonePermission, screenPermission, shell, type NoticeShell, type ShellPermission } from '@/lib/native.ts'
import { useNoticePermission } from '@/features/notifications/permission.ts'

export interface Access {
  microphone: ShellPermission | 'missing' | 'unavailable'
  notifications: ShellPermission
  screen: 'granted' | 'off' | 'settings' | 'unknown'
}

export interface MacAccess {
  notices: NoticeShell
  access: Access
}

async function screen(ask: boolean): Promise<Access['screen']> {
  const result = await screenPermission(ask)
  if (result.granted === true) return 'granted'
  if (result.granted !== false || typeof result.asked !== 'boolean') return 'unknown'
  return result.asked ? 'settings' : 'off'
}

async function microphoneStatus(native: ShellPermission): Promise<Access['microphone']> {
  if (native === 'denied') return native
  if (typeof navigator.mediaDevices?.getUserMedia !== 'function') return 'unavailable'
  // Some WebKit builds don't expose microphone permissions or return prompt even after a Mac grant.
  // An explicit web-view refusal matters; never infer an OS grant from a web-view answer.
  try {
    if ((await navigator.permissions?.query({ name: 'microphone' }))?.state === 'denied') return 'denied'
  } catch { /* Unsupported query. The native status still applies. */ }
  return native
}

/** Status only. A missing command means this isn't a bundled Mac shell with setup support. */
export async function readAccess(): Promise<MacAccess | null> {
  const { notices } = await shell()
  if (!notices) return null
  const mic = await microphonePermission().catch(() => null)
  if (mic === null) return null
  const [microphone, notifications, recording] = await Promise.all([
    microphoneStatus(mic),
    notices.permission(false).catch(() => 'unknown' as const),
    screen(false).catch(() => 'unknown' as const),
  ])
  return { notices, access: { microphone, notifications, screen: recording } }
}

/** Use the actual WebKit path, directly in the press. No recording graph, playback, transcription or upload. */
async function askMicrophone(): Promise<Access['microphone']> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
    // Even if the user left setup while macOS was asking, release every late track immediately.
    for (const track of stream.getTracks()) {
      try { track.stop() } catch { /* A detached track must not prevent stopping the rest. */ }
    }
    return stream.getAudioTracks().length ? 'granted' : 'missing'
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') return 'denied'
    if (error instanceof DOMException && error.name === 'NotFoundError') return 'missing'
    return 'unknown'
  }
}

export const canAsk = (state: Access) => state.microphone === 'prompt' || state.notifications === 'prompt' || state.screen === 'off'

// A system prompt can outlive its panel. Do not start a second sequence while it is outstanding.
let pending = false
export function askForAccess(
  { notices, access }: MacAccess,
  signal: AbortSignal,
  show: (access: Access) => void,
): Promise<void> | null {
  const foreground = () => !signal.aborted && document.visibilityState === 'visible' && document.hasFocus()
  if (pending || !foreground() || !canAsk(access)) return null
  pending = true
  const run = async () => {
    if (access.microphone === 'prompt') {
      const microphone = await askMicrophone()
      if (signal.aborted) return
      access = { ...access, microphone }
      show(access)
    }
    if (access.notifications === 'prompt' && foreground()) {
      const notifications = await notices.permission(true).catch(() => 'unknown' as const)
      if (signal.aborted) return
      useNoticePermission.setState({ state: notifications })
      access = { ...access, notifications }
      show(access)
      // A timeout can leave the notification dialog pending. Never stack another one on it.
      if (notifications !== 'granted' && notifications !== 'denied') return
    }
    // Screen access can send the user to System Settings or require a restart. Always ask last.
    if (access.screen === 'off' && foreground()) {
      const recording = await screen(true).catch(() => 'unknown' as const)
      if (!signal.aborted) show({ ...access, screen: recording })
    }
  }
  return run().finally(() => { pending = false })
}
