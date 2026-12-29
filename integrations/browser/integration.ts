import { Type } from 'typebox'
import { defineIntegration } from '#shared/integration/manifest.ts'

/**
 * Hobkin's built-in native Canvas browser, driven by agents through `browser_run` and `hobkin browser`.
 * What each command answers is `BrowserResults` in `protocol.ts`.
 */

const receipt = { id: Type.String({ maxLength: 64 }), owner: Type.String({ maxLength: 72 }) }

const routine = { id: Type.String({ maxLength: 36 }), lease: Type.String({ maxLength: 36 }) }

export default defineIntegration({
  id: 'browser',
  name: 'Browser',
  line: "Hobkin's native Canvas browser",
  screens: [],
  commands: {
    'browser.routine.claim': {
      description: 'Take one approved step for an isolated routine browser.',
      runs: 'host',
      args: Type.Object(routine, { additionalProperties: false }),
    },
    'browser.routine.finish': {
      description: 'Return an isolated routine browser result.',
      runs: 'host',
      args: Type.Object({
        ...routine, text: Type.String({ maxLength: 32000 }), failed: Type.Optional(Type.Boolean()), handedOff: Type.Boolean(),
        timeout: Type.Optional(Type.Union([Type.Literal('load'), Type.Literal('read')])),
        staleClick: Type.Optional(Type.Literal(true)),
      }, { additionalProperties: false }),
    },
    'browser.canvas.claim': {
      description: 'Take one pending navigation for the visible canvas.',
      runs: 'host',
      args: Type.Object(receipt, { additionalProperties: false }),
    },
    'browser.canvas.finish': {
      description: 'Return what happened in the visible canvas.',
      runs: 'host',
      args: Type.Object({ ...receipt, text: Type.String({ maxLength: 32000 }), failed: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
    },
    'browser.canvas.release': {
      description: 'Release Hobkin control indicator on a canvas owner.',
      runs: 'host',
      args: Type.Object({ owner: Type.String({ maxLength: 72 }) }, { additionalProperties: false }),
    },
  },
})
