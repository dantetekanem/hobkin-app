import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AntigravityMcpBridge, claudeMcpConfig } from '../src/antigravity/mcp-bridge.ts'
import type { RuntimeIntegrations } from '../src/integration-host.ts'

test('AntigravityMcpBridge forwards the concrete run id as call.agent so durable and session agents own their canvas', async (t) => {
  const seen: { name: string; args: unknown; call: { agent: string; id: string } }[] = []
  const runtime: RuntimeIntegrations = {
    tools: () => [
      {
        name: 'browser_run',
        description: 'Drive browser',
        parameters: { type: 'object', properties: {} },
      },
    ],
    callTool: async (name, args, call) => {
      seen.push({ name, args, call })
      return { text: 'ok' }
    },
    hookedTools: () => [],
    beforeTool: async () => null,
    afterTool: async () => null,
    workflowFolders: () => [],
  }

  const bridge = new AntigravityMcpBridge(() => runtime)
  t.after(() => bridge.close())

  const prepared = await bridge.prepare({ agent: 'durable', id: 'hobkin:874beeff:3' })
  assert.equal(prepared.servers.length, 1)
  const server = prepared.servers[0]!
  const url = server.env.find((e) => e.name === 'HOBKIN_MCP_URL')?.value
  const token = server.env.find((e) => e.name === 'HOBKIN_MCP_TOKEN')?.value
  assert.ok(url && token)

  // Claude Code --mcp-config formatting carries the exact command, args, and env map.
  const claudeJson = claudeMcpConfig(prepared.servers)
  assert.ok(claudeJson)
  const parsed = JSON.parse(claudeJson) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> }
  assert.equal(parsed.mcpServers.hobkin?.command, server.command)
  assert.deepEqual(parsed.mcpServers.hobkin?.args, server.args)
  assert.equal(parsed.mcpServers.hobkin?.env.HOBKIN_MCP_URL, url)
  assert.equal(parsed.mcpServers.hobkin?.env.HOBKIN_MCP_TOKEN, token)

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ method: 'tools/call', params: { name: 'browser_run', arguments: { target: 'canvas', do: 'read' } } }),
  })
  assert.equal(response.status, 200)
  assert.equal(seen.length, 1)
  assert.equal(seen[0]!.call.agent, 'hobkin:874beeff:3', 'agent must be the run id, not the agent kind')
  assert.notEqual(seen[0]!.call.id, 'hobkin:874beeff:3', 'call id must be unique per tool call')

  // Releasing invalidates the bearer token immediately.
  prepared.release()
  const afterRelease = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ method: 'tools/list' }),
  })
  assert.equal(afterRelease.status, 401)
})
