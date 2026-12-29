import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { GONE } from '#host/remote/lists.ts'
import { Type } from 'typebox'
import type { AgentTool, HostPartFactory } from '#host/integration-contract.ts'
import type { Candidate, CreateRoom, DeleteRoom, OwnerAction } from './contract.ts'
import type { UpdateSettingsArgs } from './debate-config.ts'
import { invitationFields, minutes } from './integration.ts'
import { object } from './protocol.ts'
import { Coordinator, type Access } from './coordinator.ts'
import { Journal } from './journal.ts'
import { LiveSummarizer } from './live-summary.ts'
import { ConferenceSettingsStore } from './settings.ts'
import { readSources } from './sources.ts'
import { SwarmProposals } from './swarm-proposals.ts'
import { participantTools, swarmTools } from './tools.ts'

const request = object({ ...invitationFields, project: Type.Optional(Type.String({ maxLength: 4096 })), minutes: Type.Optional(minutes) })

// The chat bridge carries an invitation, never a launch plan, transcript, or owner action.
export function invitation(list: () => Candidate[], create: (input: CreateRoom) => Promise<string>): AgentTool<typeof request> {
  return {
    name: 'invite',
    description: 'Only when the user asks, invite 3–10 existing durable agents to a live conference on any topic. Each keeps its own chat, context and tools, and takes part through the conference_room_* tools. Agents may be in Home or different projects, and a busy one joins when it is free. Use the exact durable:xxxxxxxx handles from hobkin agents list --kind durable, with an individual role and agenda for each. This sends invitations immediately. Never launch, interrupt or substitute an agent. Use the user’s actual request for goal. Put each requested decision or usable artifact in outputs, in order, one vote per item. Preserve exact requirements, including words to say, timing and fallbacks. With no outputs the goal is the only decision. Roles and concerns do not add votes. Pass project, an absolute folder, only when the discussion is about its files. reportOnly prevents follow-up work, not concrete recommendations or requested wording. Default 180 minutes. The user watches and controls the room in Conference Room.',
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
        throw Error('Invite existing durable agents that are available. No invitations were sent.')
      }
      const room = await create({ ...policy, title, goal, invites, project, minutes, web: false })
      return JSON.stringify({ room, invited: invites.length })
    },
  }
}

const host: HostPartFactory = context => {
  let coordinator: Coordinator | undefined
  // Agents take part in their own chats. A host that cannot run those turns still has the older read-only seats.
  function access(): Access | undefined {
    const conference = context.conferenceAgents?.()
    return conference ? { conference } : context.restrictedAgents?.()
  }
  // The desktop discovers integrations before opening the user's durable store.
  function current() {
    if (!coordinator) {
      const agents = access()
      if (!agents) throw Error('This build of Hobkin cannot bring agents into a conference.')
      const root = context.dataRoot()
      const folder = join(root, 'integrations', context.id)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      coordinator = new Coordinator(new Journal(join(folder, 'rooms.sqlite')), agents, context.changed, {
        readSources:(project,ids,signal)=>readSources(root,project,ids,signal),
        proposals: new SwarmProposals(join(folder, 'swarm-proposals.json')),
        settings: new ConferenceSettingsStore(join(folder, 'settings.json')),
        summaries: new LiveSummarizer({ path: join(folder, 'live-summaries.json'), ask: context.ask, log: context.log }),
        log: context.log,
        phoneChanged: context.phoneChanged,
      })
      coordinator.start()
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
    // A phone read cannot open a journal, start a coordinator or resume a report writer.
    phoneConferences: id => coordinator?.phone.read(id) ?? GONE,
    // A transcript or ballot never belongs in the global window snapshot or agent command catalog.
    handlers: {
      'conference-room.agent-activity': ({id}: {id:string}) => current().activity.read(id),
      'conference-room.watch': (args: {room?:string;version?:string}) => current().watch(args),
      'conference-room.create': (args: CreateRoom) => current().create(args),
      'conference-room.settings': () => current().getSettings(),
      'conference-room.update-settings': (args: UpdateSettingsArgs) => current().updateSettings(args),
      'conference-room.delete': (request: DeleteRoom) => current().remove(request),
      'conference-room.approve-swarm': ({proposal,confirm}: {proposal:string;confirm:true}) => current().approveSwarm(proposal,confirm),
      'conference-room.dismiss-swarm': ({proposal}: {proposal:string}) => current().dismissSwarm(proposal),
      'conference-room.control': ({room,action}: {room:string;action:OwnerAction}) => current().control(room,action),
    },
    tools: [invitation(() => current().candidates(), input => current().create(input)), ...swarmTools(current), ...participantTools(current)],
    pauseBlocker: () => coordinator?.hasSessions ? 'Finish or stop the active conference before turning off Conference Room.' : undefined,
    async close() { await coordinator?.close() },
  }
}
export default host
