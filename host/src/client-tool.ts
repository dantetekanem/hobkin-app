import { Type } from 'typebox'
import { Check } from 'typebox/value'
import { allCommands, commandDefinition, type CommandDefinition } from '#shared/commands/registry.ts'
import type { CommandOutcome } from './commands.ts'

/**
 * Hobkin's way into the app: one tool, `client`, that lists, describes and runs the app's own commands
 * (`013-hobkin-access`). Only the commands marked for Hobkin run through it. One that changes something outside
 * the app, such as Pi's setup, needs the user's yes in the window, so Hobkin is told to send the user there.
 */

export const CLIENT_TOOL = 'client'
const REVIEW_NAME = 'Change Review'

export interface ClientToolOptions {
  /** Runs a command exactly as a click in the window does, arguments checked first. */
  run: (name: string, args: unknown, signal?: AbortSignal) => Promise<CommandOutcome>
}

const parameters = Type.Object(
  {
    action: Type.Union([Type.Literal('list'), Type.Literal('describe'), Type.Literal('run')], { description: 'list: the commands Hobkin may run. describe: one command and its arguments. run: run one.' }),
    name: Type.Optional(Type.String({ description: 'The command, such as signin.start. For describe and run.' })),
    args: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: 'The command arguments. For run.' })),
  },
  { additionalProperties: false },
)

interface ClientToolCall {
  action: 'list' | 'describe' | 'run'
  name?: string
  args?: Record<string, unknown>
}

const reply = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], details: value })

/** The command, when Hobkin may run it. Otherwise why not, in words Hobkin can pass on. */
function commandFor(name: string | undefined): [string, CommandDefinition] {
  const command = name ? commandDefinition(name) : undefined
  if (!name || !command) throw Error(`There is no command named "${name ?? ''}". Use the list action to see them.`)
  if (command.outside) throw Error(`${name} changes something outside the app, so it needs the user's yes in the window. Tell the user where to do it.`)
  if (!command.hobkin) throw Error(`Hobkin cannot run ${name} through this tool.`)
  return [name, command]
}

export function createClientTool({ run }: ClientToolOptions) {
  return {
    name: CLIENT_TOOL,
    label: 'Hobkin app',
    description: [
      "Use the Hobkin app's own commands, the ones its window runs for the user's clicks.",
      'Through it you can list the model providers Pi knows and whether each is connected, say how to set up an API key without the key passing through the app, and start or cancel a sign-in to a provider such as a ChatGPT or Claude subscription, which the user then approves in the browser.',
      "Use the canvas only when the user asks you to draw, sketch, diagram or show something there; never on your own. canvas.show opens your canvas, the right side of the user's window, on a web page (http or https), such as an app you are testing; canvas.draw puts a drawing of your own there, one whole HTML document such as a diagram, a whiteboard or a mock-up, which changes in place when you draw it again; canvas.read says what is on it, canvas.save writes the drawing to a file, and canvas.close closes it.",
      "appearance.set changes the app's theme when the user asks for one, such as a Matrix one or an old terminal: five colors, and a style for fonts, sizes, corners, lines, buttons, glow, scanlines, a backdrop image, colors that move, moving art drawn by the theme's own JavaScript, and CSS for named parts. Read appearance.guide first, and keep an image the user gave with appearance.image and code you wrote with appearance.scene. appearance.use puts the app on its own system, light, dark or northern-lights theme, which is how to go back from a custom theme.",
      'The app keeps every custom theme, newest first, up to 12: appearance.themes lists them with when each was made, and appearance.pick puts one back on, such as the one from yesterday or the one before this. appearance.rename and appearance.remove tidy the list.',
      "Use 'Change Review' to prepare a review of a finished change or pull request. During a review, the user's message says which review, step and node they are on. review.map reads the whole review; walk it one node at a time along each test's path, with review.code for a node's lines, review.show to move the user's view to what you are talking about, and review.note to leave a comment for each fix. The verdict, and sending the fixes to an agent, are the user's, in the review panel.",
      'When the user asks you to stop or end an agent, or to put one on another model or thinking level, find it with agent.list or hobkin.list, then use agent.stop or hobkin.end, or agent.change or hobkin.change. Never do any of these on your own.',
      'For setup advice, run models.profiles once for the connected provider to compare Light, Balanced and Heavy without saving. For other commands start with action "list". Never ask the user for a key, token or password: give them the steps from models.key-help instead.',
    ].join(' '),
    promptSnippet: "client: run the Hobkin app's commands, such as listing model providers, starting a sign-in, or starting Change Review",
    parameters,
    async execute(_id: string, params: ClientToolCall, signal?: AbortSignal) {
      if (!Check(parameters, params)) throw Error('Invalid client tool arguments.')
      const { action, name, args } = params
      if (action === 'list') {
        return reply(
          allCommands()
            .filter(([, command]) => command.hobkin && !command.outside)
            .map(([command, { description }]) => ({ name: command === 'review.prepare' ? REVIEW_NAME : command, description })),
        )
      }
      const [command, { description, args: schema }] = commandFor(name === REVIEW_NAME || name === 'changeReview' ? 'review.prepare' : name)
      if (action === 'describe') return reply({ name, description, args: schema })

      const outcome = await run(command, args ?? {}, signal)
      if (!outcome.ok) throw Error(outcome.error.message)
      return reply(outcome.value)
    },
  }
}
