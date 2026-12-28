import { useSettings } from '@/features/settings/store.ts'
import { play, wakeStory } from '@/features/sound/index.ts'
import { useSetup } from './store.ts'

/** Only the character in this visit gets to demonstrate its voice. Never change the app's sound style. */
function inThisStory() {
  const { run } = useSetup.getState()
  return (enabled: boolean) => {
    const { open, automaticTools, tale, answers, run: current } = useSetup.getState()
    if (!open || current !== run || tale.ended || !automaticTools) return false
    if (answers.sound === undefined && (tale.at === 'hello' || tale.at === 'sound')) return true
    return enabled && answers.sound !== false
  }
}

export function wakeCharacter() {
  wakeStory(inThisStory())
}

export function playStory(name: 'hop' | 'land' | 'talk' | 'cheer', detail?: { word: string }) {
  play(name, { ...detail, story: inThisStory() })
}

/** Apply the choice during the real press, while the web view allows audio to start. */
export function chooseStorySound(enabled: boolean) {
  useSetup.getState().note({ sound: enabled })
  useSettings.getState().setSound(enabled)
  if (enabled) playStory('cheer')
}
