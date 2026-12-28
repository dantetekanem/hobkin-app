import { useView } from '@/app/view-store.ts'
import { runnerFor } from '@/integration/commands.ts'
import { hostStore } from '@/lib/host/client.ts'
import type { CreateRoom, DeleteRoom, OwnerAction, Screen, SwarmApproval } from './contract.ts'
import type { DebateConfig, UpdateSettingsArgs } from './debate-config.ts'
import manifest from './integration.ts'
import { agentTarget, type Watch } from './window/model.ts'

const run = runnerFor<{
  'conference-room.watch': Screen
  'conference-room.create': string
  'conference-room.settings': DebateConfig
  'conference-room.update-settings': DebateConfig
  'conference-room.control': void
  'conference-room.delete': void
  'conference-room.approve-swarm': SwarmApproval
  'conference-room.dismiss-swarm': void
}>()(manifest)

// Native commands have no wire cancellation. The host bounds the wait; watchScreen discards late replies.
export const watch: Watch = (room, version, signal) => {
  signal.throwIfAborted()
  return run('conference-room.watch', { room, version })
}
export const create = (input: CreateRoom) => run('conference-room.create', input)
export const readSettings = () => run('conference-room.settings')
export const updateSettings = (args: UpdateSettingsArgs) => run('conference-room.update-settings', args)
export const control = (room: string, action: OwnerAction) => run('conference-room.control', { room, action })
export const approveSwarm = (proposal: string) => run('conference-room.approve-swarm', { proposal, confirm: true })
export const dismissSwarm = (proposal: string) => run('conference-room.dismiss-swarm', { proposal })

export const currentScreen = () => useView.getState().screen === manifest.screens[0].id

export async function erase(request: DeleteRoom) {
  if (!currentScreen()) throw Error('Open Conference Room to delete a room.')
  await run('conference-room.delete', request)
}

export function openAgent(id: string, event: MouseEvent) {
  const active = event.isTrusted && navigator.userActivation?.isActive === true && currentScreen()
  const target = agentTarget(id, hostStore.getState().snapshot.hobkins ?? [], active)
  if (target) useView.getState().openAgentCanvas(target)
}
