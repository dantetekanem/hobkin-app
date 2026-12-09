import { create } from 'zustand'
import type { SkillFile, SkillsState } from '#shared/pi-resources/wire.ts'
import { hostStore, isLive, runCommand, useHasHost } from '@/lib/host/index.ts'
import { SAMPLE_SKILLS, sampleFile } from './sample-data.ts'

/**
 * The Skills page's state (039-skills-and-extensions): what the host last read from Pi, and the sample for a window
 * with no host. The host answers each command with Pi's list as it stands, so the page keeps the latest answer.
 */
interface SkillsStore {
  /** What the host last read from Pi. Null until it answers. */
  live: SkillsState | null
  /** The sample. Turning one of its skills off changes only this. */
  sample: SkillsState
  /** The skills being turned off or on now, by path. */
  turning: readonly string[]
}

export const useSkills = create<SkillsStore>()(() => ({ live: null, sample: SAMPLE_SKILLS, turning: [] }))
hostStore.subscribe((next,previous)=>{ if(next.home!==previous.home||next.epoch!==previous.epoch||next.owner!==previous.owner)useSkills.setState({live:null,turning:[]}) })
const owned = async <T,>(work:()=>Promise<T>):Promise<T> => {
  const origin=hostStore.getState(),value=await work(),next=hostStore.getState()
  if(next.home!==origin.home||next.epoch!==origin.epoch||next.owner!==origin.owner||!isLive(next)||next.snapshot.connection!=='connected')throw Error('The skills home changed.')
  return value
}

/** What the page can do. Each rejects with the reason it did not happen, in words the page shows. */
export interface SkillActions {
  refresh(): Promise<void>
  turn(path: string, on: boolean, version?: string): Promise<void>
  read(path: string): Promise<SkillFile>
}

async function turning(path: string, work: () => Promise<void>): Promise<void> {
  useSkills.setState(({ turning: now }) => ({ turning: [...now, path] }))
  try {
    await work()
  } finally {
    useSkills.setState(({ turning: now }) => ({ turning: now.filter((one) => one !== path) }))
  }
}

/** With a host, each action is a command the host carries out through Pi's own code, and the page draws its answer. */
const hostActions: SkillActions = {
  refresh: async () => {
    useSkills.setState({ live: await owned(()=>runCommand('skills.refresh')) })
  },
  turn: (path, on, version) =>
    turning(path, async () => {
      useSkills.setState({ live: await owned(()=>on ? runCommand('skills.turn-on', { path, version }) : runCommand('skills.turn-off', { path, version })) })
    }),
  read: (path) => owned(()=>runCommand('skills.read', { path })),
}

const sampleActions: SkillActions = {
  refresh: async () => {},
  turn: async (path, on) => {
    useSkills.setState(({ sample }) => ({ sample: { ...sample, skills: sample.skills.map((skill) => (skill.path === path ? { ...skill, on } : skill)) } }))
  },
  read: async (path) => {
    const skill = useSkills.getState().sample.skills.find((candidate) => candidate.path === path)
    if (!skill) throw Error('That skill is not in the sample.')
    return sampleFile(skill)
  },
}

export const skillActions = (live: boolean): SkillActions => (live ? hostActions : sampleActions)

/** What the page draws: with a host, only what it read from Pi, and null until it answers. Without one, the sample. */
export function useShownSkills(): { live: boolean; state: SkillsState | null } {
  const live = useHasHost()
  const fromHost = useSkills((store) => store.live)
  const sample = useSkills((store) => store.sample)
  return { live, state: live ? fromHost : sample }
}
