import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Type } from 'typebox'
import type { AgentTool, HostPartFactory } from '#host/integration-contract.ts'
import type { Candidate, CreateRoom, DeleteRoom, OwnerAction } from './contract.ts'
import { invitationFields, minutes } from './integration.ts'
import { object } from './protocol.ts'
import { Coordinator } from './coordinator.ts'
import { Journal } from './journal.ts'
import { readSources } from './sources.ts'

const request = object({ ...invitationFields, project: Type.Optional(Type.String({ maxLength: 4096 })), minutes: Type.Optional(minutes) })

// The chat bridge carries an invitation, never a launch plan, transcript, or owner action.
export function invitation(list: () => Candidate[], create: (input: CreateRoom) => Promise<string>): AgentTool<typeof request> {
  return {
    name: 'invite',
    description: 'Only when the user asks, invite 3–10 existing, waiting durable agents to discuss any topic directly in their own sessions with their existing context and personas. Agents may be in Home or different projects. Omit project for a discussion without files, or pass the absolute project folder when relevant. Use the exact durable:xxxxxxxx handles from hobkin agents list --kind durable, with an individual role and agenda for each. This sends invitations immediately. Never launch, interrupt or substitute an agent. Use outputs for separate requested deliverables. Set noResearch when agents already have their research ready (automatic when all invited agents already have completed turns and isolated/requireSources/web are off). Set isolated only for fresh research without earlier chats, reportOnly to forbid post-work, requireSources only with a matching owner-supplied data grant. Default 180 minutes, no web. The user watches and controls the room in Conference Room.',
    agents: ['main', 'durable'],
    parameters: request,
    async execute({ title, goal, invites: given, project = '', minutes = 180, ...policy }, run) {
      run.signal?.throwIfAborted()
      if (run.agent !== '#main' && !/^hobkin:[a-f0-9]{8}:[0-9]+$/.test(run.agent)) throw Error('Only a chat can invite agents.')
      const invites = given.map(({ id, role, agenda }) => ({ id: id.replace(/^durable:/, ''), role, agenda }))
      const ids = new Set(invites.map(i => i.id))
      if (ids.size !== invites.length) throw Error('Choose distinct durable agents.')
      const available = new Set(list().map(m => m.id))
      if (invites.some(i => !available.has(i.id))) {
        throw Error('Invite existing, waiting agents. No invitations were sent.')
      }
      // The host atomically rechecks every seat on reservation, including any new work since list().
      const room = await create({ ...policy, title, goal, invites, project, minutes, web: false })
      return JSON.stringify({ room, invited: invites.length })
    },
  }
}

const host: HostPartFactory = context => {
  let coordinator: Coordinator | undefined
  // The desktop discovers integrations before opening the user's durable store.
  function current() {
    if (!coordinator) {
      const access = context.restrictedAgents?.()
      if (!access) throw Error('This build of Hobkin cannot reserve read-only agents.')
      const root = context.dataRoot()
      const folder = join(root, 'integrations', context.id)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      coordinator = new Coordinator(new Journal(join(folder, 'rooms.sqlite')), access, context.changed, {
        readSources:(project,ids,signal)=>readSources(root,project,ids,signal),
      })
    }
    return coordinator
  }
  return {
    // The first live snapshot replays history even when only agent windows are open.
    // Discovery can precede the desktop opening its own home. No other data root is valid.
    state() {
      if (!context.live) return
      if (!coordinator) {
        try { context.dataRoot() } catch { return }
      }
      return current().activity.state()
    },
    // A transcript or ballot never belongs in the global window snapshot or agent command catalog.
    handlers: {
      'conference-room.agent-activity': ({id}: {id:string}) => current().activity.read(id),
      'conference-room.watch': (args: {room?:string;version?:string}) => current().watch(args),
      'conference-room.create': (args: CreateRoom) => current().create(args),
      'conference-room.delete': (request: DeleteRoom) => current().remove(request),
      'conference-room.control': ({room,action}: {room:string;action:OwnerAction}) => current().control(room,action),
    },
    tools: [invitation(() => context.restrictedAgents?.().list() ?? [], input => current().create(input))],
    pauseBlocker: () => coordinator?.hasSessions ? 'Finish or stop the active conference before turning off Conference Room.' : undefined,
    async close() { await coordinator?.close() },
  }
}
export default host
