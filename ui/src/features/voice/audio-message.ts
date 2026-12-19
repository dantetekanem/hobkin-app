import { audioNoteMessage, type AudioNoteResult } from '#shared/protocol/audio-note.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'

function sameOwner() {
  const { home, epoch } = hostStore.getState()
  return () => {
    const current = hostStore.getState()
    return current.home === home && current.epoch === epoch && current.link === 'open'
  }
}

/** A dedicated local-only command also fails closed against older hosts that sent notes to Live. */
export async function sendAudioMessage<T>(
  data: string, message: string, deliver: (text: string) => Promise<T>,
  save: (args: { data: string }) => Promise<AudioNoteResult> = args => runCommand('voice.saveRecording', args),
  current = sameOwner(),
): Promise<T> {
  const note = await save({ data })
  if (!current()) throw Error('The connected host changed. The message was not delivered.')
  // Check and submit in the same task, without a promise continuation between them.
  return deliver(audioNoteMessage(message, note))
}
