import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Integrations, type McpSource, type PiMcpServer } from '../src/integrations.ts'
import { McpOperator } from '../src/mcp-operator.ts'
import { mcpOperatorHttp } from '../src/mcp-operator-http.ts'

const mcpCmdMod = await import('../../packages/hobkin/src/cli/mcp-command.mjs' as string) as {
  runMcpCommand: (root: string, args: string[]) => Promise<string>
}

test('B11b & B11c: explicit check returns admitted tools/redacted errors with cancellation & stale guards; enable/disable/remove enforce exact generation, approval, sibling preservation & read-back', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-b11-mcp-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'client'), { recursive: true })
  const path = join(root, 'mcp.json')
  const secret = 'SUPER-SECRET-TOKEN-999'
  const writeConfig = (servers: PiMcpServer[]) => {
    const tmp = `${path}.tmp-${Date.now()}-${Math.random()}`
    writeFileSync(tmp, JSON.stringify(servers))
    renameSync(tmp, path)
  }
  writeConfig([
    { name: 'docs', config: { url: 'https://docs.example.invalid', headers: { Authorization: secret } } },
    { name: 'sibling', config: { command: 'keep-me', enabled: true } },
    { name: 'off', config: { command: 'disabled-cmd', enabled: false } },
  ])

  let checkCalls = 0
  let blockCheck: ((v: void) => void) | null = null
  let mutateDuringCheck = false
  const source: McpSource = {
    path,
    load: () => ({ servers: JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[], problems: [] }),
    check: async (server, _progress, signal) => {
      checkCalls++
      if (blockCheck) {
        await new Promise<void>(resolve => {
          const done = () => resolve()
          signal.addEventListener('abort', done, { once: true })
          blockCheck = done
        })
      }
      if (mutateDuringCheck) {
        mutateDuringCheck = false
        writeConfig([
          { name: 'docs', config: { url: 'https://replaced.example.invalid' } },
          { name: 'sibling', config: { command: 'keep-me', enabled: true } },
          { name: 'off', config: { command: 'disabled-cmd', enabled: false } },
        ])
      }
      return {
        state: server.name === 'docs' ? 'connected' : 'failed',
        error: server.name === 'docs' ? null : `failed with ${secret}`,
        tools: [
          { name: 'search_docs', description: 'Reads docs', annotations: { readOnlyHint: true } },
          { name: 'edit_doc', description: 'Changes doc', annotations: { readOnlyHint: false } },
          { name: `bad ${secret}`, description: 'filtered out' },
        ],
      }
    },
    setEnabled: (name, on) => {
      const current = JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[]
      writeConfig(current.map(s => s.name === name ? { ...s, config: { ...s.config, enabled: on } } : s))
    },
    remove: name => {
      const current = JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[]
      const next = current.filter(s => s.name !== name)
      if (next.length === current.length) return false
      writeConfig(next)
      return true
    },
  }

  const integrations = new Integrations({ source: async () => source, onChange: () => {} })
  t.after(() => integrations.close())

  const seat = { home: root, root, epoch: 'e1' }
  let approve = false
  let replaceDuringConfirm = false
  const prompts: string[] = []
  const operator = new McpOperator({
    capture: () => seat,
    read: () => integrations.operatorRead(),
    check: (name, signal) => integrations.operatorCheck(name, signal),
    mutate: {
      generation: name => integrations.operatorGeneration(name),
      confirm: async prompt => {
        prompts.push(prompt)
        if (replaceDuringConfirm) {
          replaceDuringConfirm = false
          const current = JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[]
          writeConfig(current.map(s => s.name === 'docs' ? { ...s, config: { url: 'https://concurrent-replacement.invalid' } } : s))
        }
        return approve
      },
      apply: (action, name, gen) => integrations.operatorMutate(action, name, gen),
    },
  })

  const token = 'fixture-b11-api-token'
  const server = createServer((req, res) => {
    if (!mcpOperatorHttp(token, () => seat, operator)(req, res)) res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: (server.address() as AddressInfo).port, token }))

  // B11b: refresh reads config only (0 check calls); explicit check returns admitted read/change tools and scrubs secrets
  const before = JSON.parse(await mcpCmdMod.runMcpCommand(root, ['refresh', '--json']))
  assert.equal(checkCalls, 0)
  assert.equal(before.servers.find((s: { name: string }) => s.name === 'docs').state, 'unknown')

  const checked = JSON.parse(await mcpCmdMod.runMcpCommand(root, ['check', 'docs', '--json']))
  assert.equal(checkCalls, 1)
  assert.equal(checked.servers[0].state, 'connected')
  assert.deepEqual(checked.servers[0].tools, [
    { name: 'search_docs', effect: 'read' },
    { name: 'edit_doc', effect: 'change' },
  ])
  assert.equal(JSON.stringify(checked).includes(secret), false)

  // Disabled server check skips live check
  const checkedOff = JSON.parse(await mcpCmdMod.runMcpCommand(root, ['check', 'off', '--json']))
  assert.equal(checkedOff.servers[0].state, 'disabled')
  assert.equal(checkCalls, 1)

  // Cancellation via AbortSignal cancels cleanly
  const abort = new AbortController()
  blockCheck = () => {}
  const pendingCheck = operator.run({ action: 'check', name: 'docs' }, seat, abort.signal)
  abort.abort()
  const cancelledCheck = await pendingCheck
  assert.equal(cancelledCheck.ok, false)
  if (!cancelledCheck.ok) assert.equal(cancelledCheck.code, 'cancelled')
  blockCheck = null

  // Stale replacement during check refuses cleanly
  mutateDuringCheck = true
  const staleCheck = await operator.run({ action: 'check', name: 'docs' }, seat, new AbortController().signal)
  assert.equal(staleCheck.ok, false)
  if (!staleCheck.ok) assert.equal(staleCheck.code, 'stale')

  // B11c: preview returns exact generation without writing; decline cancels without writing
  const preview = await operator.run({ action: 'disable', name: 'docs', preview: true }, seat, new AbortController().signal)
  assert.ok(preview.ok && preview.generation && preview.applied === false)
  const gen = preview.generation!
  approve = false
  await assert.rejects(mcpCmdMod.runMcpCommand(root, ['disable', 'docs', '--generation', gen]), /cancelled/)
  assert.equal((JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[]).find(s => s.name === 'docs')!.config.enabled, undefined)

  // Replacement during approval refuses stale and NEVER overwrites replacement
  approve = true
  replaceDuringConfirm = true
  await assert.rejects(mcpCmdMod.runMcpCommand(root, ['disable', 'docs', '--generation', gen]), /stale/)
  assert.equal((JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[]).find(s => s.name === 'docs')!.config.url, 'https://concurrent-replacement.invalid')
  assert.equal((JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[]).find(s => s.name === 'docs')!.config.enabled, undefined)

  // Fresh generation + approval: disable, then enable, then remove — each verified by read-back while preserving sibling
  const gen2 = await integrations.operatorGeneration('docs')
  assert.ok(gen2 && gen2 !== gen)
  const disabled = JSON.parse(await mcpCmdMod.runMcpCommand(root, ['disable', 'docs', '--generation', gen2, '--json']))
  assert.equal(disabled.applied, true)
  assert.equal(disabled.servers[0].state, 'disabled')
  assert.equal((JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[]).find(s => s.name === 'sibling')!.config.command, 'keep-me')

  const gen3 = await integrations.operatorGeneration('docs')
  assert.ok(gen3)
  const enabled = JSON.parse(await mcpCmdMod.runMcpCommand(root, ['enable', 'docs', '--generation', gen3, '--json']))
  assert.equal(enabled.applied, true)
  assert.equal(enabled.servers[0].state, 'unknown')

  // login-help never applies or claims sign-in succeeded
  const help = JSON.parse(await mcpCmdMod.runMcpCommand(root, ['login-help', 'docs', '--json']))
  assert.match(help.notice, /No login was started/)
  assert.equal(help.applied, undefined)

  const gen4 = await integrations.operatorGeneration('docs')
  assert.ok(gen4)
  const removed = JSON.parse(await mcpCmdMod.runMcpCommand(root, ['remove', 'docs', '--generation', gen4, '--json']))
  assert.equal(removed.applied, true)
  assert.deepEqual(removed.servers, [])
  assert.deepEqual((JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[]).map(s => s.name), ['sibling', 'off'])
})
