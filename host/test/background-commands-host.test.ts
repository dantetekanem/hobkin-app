import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import type { BackgroundCommand } from '#shared/protocol/background-commands.ts'
import { afterTest, Client, hostFor } from './support.ts'

/** Capture only the main agent's own handler. The child processes, snapshot, socket and window controls are real. */
interface MainTools {
  agentSchedules: { background(params: { action: 'start'; name: string; command: string }): { command: BackgroundCommand } }
}

test('the window reads real shell output and stops a running command without receiving shell text', async (t) => {
  const opening = Promise.withResolvers<MainTools>()
  const open = HobkinApplication.open
  HobkinApplication.open = async (home, options) => {
    const app = await open.call(HobkinApplication, home, options)
    opening.resolve(app.runtime as unknown as MainTools)
    return app
  }
  afterTest(t, () => { HobkinApplication.open = open })

  const window = await Client.connect(await hostFor(t))
  afterTest(t, () => window.close())
  await window.live()
  const { background } = (await opening.promise).agentSchedules
  const build = background({ action: 'start', name: 'Build', command: 'echo ready; echo warning >&2; exit 7' }).command
  const server = background({ action: 'start', name: 'Dev server', command: 'exec sleep 60' }).command
  const shown = await window.until((seen) => {
    const rows = seen.snapshot.backgroundCommands
    return rows?.some((row) => row.id === build.id && row.state === 'failed') && rows.some((row) => row.id === server.id)
  }, 'both commands and the build result')
  const rows = shown.snapshot.backgroundCommands!
  assert.equal(rows.find((row) => row.id === build.id)?.exitCode, 7)
  assert.deepEqual(rows.find((row) => row.id === server.id), server)
  assert.equal(JSON.stringify(rows).includes('warning'), false, 'the snapshot carries no output')
  assert.deepEqual(await window.run('background.output', { id: build.id }), { id: build.id, stdout: 'ready\n', stderr: 'warning\n', truncated: false })
  assert.deepEqual(await window.run('background.stop', { id: server.id }), {})
  await window.until((seen) => seen.snapshot.backgroundCommands?.some((row) => row.id === server.id && row.state === 'stopped'), 'the stopped command')
  const again = await window.command('background.stop', { id: server.id })
  assert.equal(!again.ok && again.error.message, '"Dev server" has already ended, so there is nothing to stop.')
  const odd = await window.command('background.output', { id: '../../etc/passwd' })
  assert.equal(!odd.ok && odd.error.code, 'invalid-arguments')
  assert.doesNotMatch(JSON.stringify(window.received), /exec sleep 60|echo ready/)
})
