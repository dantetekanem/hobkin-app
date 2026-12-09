import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const invMod = await import('../../packages/hobkin/src/cli/integration-inventory.mjs' as string) as {
  runIntegrationInventory: (root: string, args: string[]) => Promise<string>
}

test('B06d IN-06: capabilities exposes safe command argument descriptions and admitted surface interactions without invoking handlers or asks', async t => {
  const dir = temporaryDirectory(t)
  const home = join(dir, 'home')
  const integrationsDir = join(dir, 'integrations')
  const id = 'alpha-contrib'
  const modDir = join(integrationsDir, id)
  mkdirSync(modDir, { recursive: true })
  const marker = join(dir, 'calls.log')
  const manifest = {
    id,
    name: 'Alpha Contributions',
    line: 'Disposable B06d fixture',
    commands: {
      [`${id}.inspect`]: {
        description: 'Inspect one item.',
        runs: 'host',
        args: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'Repository slug' },
            mode: { enum: ['brief', 'full'], description: 'Detail level' },
          },
          required: ['repo'],
          additionalProperties: false,
        },
      },
    },
    screens: [{ id: 'alpha-screen', label: 'Alpha', line: 'Alpha screen', keywords: ['alpha'] }],
  }
  writeFileSync(join(modDir, 'integration.ts'), `export default ${JSON.stringify(manifest)}\n`)
  writeFileSync(join(modDir, 'host.ts'), [
    "import { appendFileSync } from 'node:fs'",
    `const marker = ${JSON.stringify(marker)}`,
    `export default () => ({ handlers: { ${JSON.stringify(`${id}.inspect`)}: () => appendFileSync(marker, 'CALLED\\n') } })`,
    '',
  ].join('\n'))

  const host = await hostFor(t, { root: home, integrationFolder: integrationsDir, keychain: false, scripted: { reply: () => ({ text: 'Fixture' }) } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()

  const raw = await invMod.runIntegrationInventory(home, ['capabilities', id, '--json'])
  const parsed = JSON.parse(raw)
  assert.equal(parsed.id, id)
  assert.equal(parsed.running, true)
  assert.deepEqual(parsed.commands, [
    {
      id: `${id}.inspect`,
      runs: 'host',
      available: true,
      args: [
        { name: 'repo', kind: 'string', required: true, description: 'Repository slug' },
        { name: 'mode', kind: 'enum', required: false, description: 'Detail level', values: ['brief', 'full'] },
      ],
    },
  ])
  assert.ok(Array.isArray(parsed.interactions))
  assert.deepEqual(parsed.interactions, [
    {
      surface: 'menu',
      target: 'alpha-screen',
      refScope: 'exact-screen-id',
      command: `hobkin open integration ${id} --screen alpha-screen`,
      menuCommand: `hobkin integrations menu show|hide ${id} --screen alpha-screen`,
      effect: 'navigate',
    },
  ])
  // Human output includes safe arg summary and warns observation ordinals are never command handles
  const human = await invMod.runIntegrationInventory(home, ['capabilities', id])
  assert.match(human, /repo: string, mode\?: brief\|full/)
  assert.match(human, /observation ordinals are never command handles/i)

  // Confirm handler was NEVER invoked while listing or inspecting capabilities
  let log = ''
  try { log = readFileSync(marker, 'utf8') } catch { /* absent = zero calls */ }
  assert.equal(log, '')
})
