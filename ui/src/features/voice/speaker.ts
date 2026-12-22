import { inMacWindow } from '@/lib/native.ts'

export interface VoiceSpeaker {
  ready: Promise<void>
  close(): void
}

/**
 * WKWebView can keep advancing its Web Audio clock while the Mac gets silence after
 * Bluetooth switches to duplex. Give the call's post-gain stream to WebKit's media
 * player instead. Only the reply enters this stream, never the microphone.
 */
export function connectVoiceSpeaker(context: AudioContext, output: AnalyserNode): VoiceSpeaker | null {
  const direct = () => {
    output.connect(context.destination)
    return null
  }
  if (!inMacWindow() || typeof Audio !== 'function' || !context.createMediaStreamDestination) return direct()

  let player: HTMLAudioElement
  let sink: MediaStreamAudioDestinationNode
  try {
    player = new Audio()
    if (!('srcObject' in player)) return direct()
    sink = context.createMediaStreamDestination()
  } catch {
    return direct()
  }

  // Start once per graph, not per packet or turn. Don't let a blocked play() hold
  // the first reply indefinitely. Closing the graph also releases that wait.
  let started!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  let attached = true
  const timeout = setTimeout(fallback, 2_000)
  const settle = () => {
    clearTimeout(timeout)
    started()
  }
  const close = () => {
    if (!attached) return
    attached = false
    settle()
    player.removeEventListener('error', fallback)
    player.removeEventListener('pause', fallback)
    player.removeEventListener('ended', fallback)
    output.disconnect()
    player.pause()
    player.srcObject = null
    for (const track of sink.stream.getTracks()) track.stop()
  }
  function fallback() {
    if (!attached) return
    // Retire this route before connecting another. A late play rejection from a
    // replaced graph must never revive its output or duplicate the next turn.
    close()
    if (context.state !== 'closed') direct()
  }

  try {
    output.connect(sink)
    player.srcObject = sink.stream
    player.addEventListener('error', fallback)
    player.addEventListener('pause', fallback)
    player.addEventListener('ended', fallback)
    void player.play().then(settle, fallback)
  } catch {
    fallback()
  }
  return { ready, close }
}
