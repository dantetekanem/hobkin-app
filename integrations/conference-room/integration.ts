import { Type } from 'typebox'
import type { IntegrationManifest } from '#shared/integration/manifest.ts'
import { debateConfigPatchSchema, updateSettingsArgsSchema } from './debate-config.ts'
import { line, object } from './protocol.ts'

export const minutes = Type.Integer({ minimum: 1, maximum: 525600 })
const id = line(128)
export const invitationFields = {
  reportOnly:Type.Optional(Type.Boolean()),
  outputs:Type.Optional(Type.Array(line(400),{minItems:1,maxItems:20,uniqueItems:true})),
  debate: Type.Optional(debateConfigPatchSchema),
  title: line(160), goal: line(2000),
  invites: Type.Array(object({ id, role: line(120), agenda: line(1600) }), { minItems: 3, maxItems: 10 }),
}
const screen = {
  id: 'conference-room', label: 'Conference Room', agentActivity: true,
  line: 'Bring durable agents together to discuss a goal and decide what to do next.',
  keywords: ['conference', 'meeting', 'debate', 'vote', 'notebook', 'decisions'],
} as const

// None of these commands are offered to an agent. Participants speak through the tools in tools.ts.
export default {
  id: 'conference-room', name: 'Conference Room', experimental: true, line: screen.line, screens: [screen],
  commands: {
    'conference-room.agent-activity': {
      description: 'Read one participating agent’s activity for its own conversation.', runs: 'host', privateWindow: true,
      args: object({ id: Type.String({ pattern: '^[a-f0-9]{8}$' }) }),
    },
    'conference-room.watch': {
      description: 'Read the selected conference and wait for changes.', runs: 'host', privateWindow: true,
      args: object({ room: Type.Optional(id), version: Type.Optional(line(200)) }),
    },
    'conference-room.create': {
      description: 'Invite the selected local agents to a live discussion.', runs: 'host', privateWindow: true,
      args: object({ ...invitationFields, project: Type.String({ maxLength: 4096 }), minutes, web: Type.Boolean() }),
    },
    'conference-room.settings': {
      description: 'Read saved default debate settings for Conference Room.', runs: 'host', privateWindow: true,
      args: object({}),
    },
    'conference-room.update-settings': {
      description: 'Update saved default debate settings for Conference Room.', runs: 'host', privateWindow: true,
      args: updateSettingsArgsSchema,
    },
    'conference-room.delete': {
      description: 'Permanently delete one confirmed, finished conference.', runs: 'host', privateWindow: true,
      args: object({ room: id, revision: Type.Integer({ minimum: 1 }), confirm: Type.Literal(true) }),
    },
    'conference-room.approve-swarm': {
      description: 'Restore the agents of one proposed swarm conference and open its room.', runs: 'host', privateWindow: true,
      args: object({ proposal: id, confirm: Type.Literal(true) }),
    },
    'conference-room.dismiss-swarm': {
      description: 'Discard one proposed swarm conference.', runs: 'host', privateWindow: true,
      args: object({ proposal: id }),
    },
    'conference-room.control': {
      description: 'Guide the discussion, add a required outcome, defer, change the duration, approve an extension or confirm a stop.', runs: 'host', privateWindow: true,
      args: object({ room: id, action: Type.Union([
        object({ type: Type.Literal('cancel'), confirm: Type.Literal(true) }),
        object({ type: Type.Literal('extend'), minutes }), object({ type: Type.Literal('time'), minutes }),
        object({ type: Type.Literal('guide'), text: line(2000) }), object({ type: Type.Literal('require'), text: line(400) }),
        object({ type: Type.Literal('defer'), motion: id }),
      ]) }),
    },
  },
} satisfies IntegrationManifest
