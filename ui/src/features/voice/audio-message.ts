import { audioNotesMessage, type AudioNoteResult } from '#shared/protocol/audio-note.ts'
import { hostStore } from '@/lib/host/client.ts'
import type { AudioDraftClip } from './audio-note-state.ts'
import { saveRecording } from './audio-upload.ts'

type Save = (pcm: Blob, current: () => boolean) => Promise<AudioNoteResult>
type Owner = Pick<ReturnType<typeof hostStore.getState>, 'home' | 'epoch'>

function sameOwner(owner: Owner) {
  const { home, epoch, link } = hostStore.getState()
  return home === owner.home && epoch === owner.epoch && link === 'open'
}

// A refused send can retry with the same blobs. Dropping the draft lets these entries be collected.
const saved = new WeakMap<Blob, Owner & { id: string; save: Save; note: AudioNoteResult }>()

/** Save every clip locally, then submit a single message with all of the pointers in recording order. */
export async function sendAudioMessage<T>(
  clips: readonly AudioDraftClip[], message: string, deliver: (text: string) => Promise<T>,
  save: Save = saveRecording,
  current?: () => boolean,
): Promise<T> {
  const { home, epoch } = hostStore.getState()
  const owner = { home, epoch }
  const ownsSend = current ?? (() => sameOwner(owner))
  const checkOwner = () => {
    if (!ownsSend()) throw Error('The connected host changed. The message was not delivered.')
  }
  if (!clips.length) throw Error('There are no recordings to send.')
  const notes: AudioNoteResult[] = []
  for (const { id, pcm } of clips) {
    checkOwner()
    const cached = saved.get(pcm)
    if (cached && cached.id === id && cached.save === save && cached.home === home && cached.epoch === epoch) {
      notes.push(cached.note)
      continue
    }
    const note = await save(pcm, ownsSend)
    checkOwner()
    saved.set(pcm, { ...owner, id, save, note })
    notes.push(note)
  }
  // Check and submit in the same task, without a promise continuation between them.
  checkOwner()
  return deliver(audioNotesMessage(message, notes))
}
