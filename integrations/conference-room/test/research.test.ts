import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { Library } from '../research.ts'

test('a discussion needs no filesystem; Home, its ancestors and relative folders cannot be research roots', async () => {
  const book = await Library.open('', false)
  expect(book.index('anything')).toEqual([])
  await expect(book.read(['PLAN.md'], 'any', AbortSignal.timeout(2000))).rejects.toThrow()
  for (const folder of ['.', '/', homedir(), join(homedir(), '..')]) {
    await expect(Library.open(folder, false)).rejects.toThrow()
  }
})

test('only bounded text in the selected project is readable; lines remain traceable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'library-'))
  try {
    const project = join(root, 'project')
    mkdirSync(project)
    writeFileSync(join(root, 'outside.md'), 'not allowed')
    for (const name of ['.env', 'credentials.json', 'backup.sqlite', '.hidden.md']) writeFileSync(join(project, name), 'private')
    symlinkSync(join(root, 'outside.md'), join(project, 'linked.md'))
    writeFileSync(join(project, 'camera.cpp'), 'int x;\n// hold camera still\nAPI_KEY = "example";')
    const book = await Library.open(project, false)
    expect(book.index('camera')).toEqual(['camera.cpp'])
    const result = await book.read(['camera.cpp'], 'hold', AbortSignal.timeout(2000))
    expect(result).toContain('2: // hold camera still')
    expect(result).not.toContain('example')
    expect(book.quote('camera.cpp:2')).toBe('// hold camera still')
    expect(book.quote('camera.cpp:9')).toBeUndefined()
    await expect(book.read(['../outside.md'], '', AbortSignal.timeout(2000))).rejects.toThrow()
    await expect(book.search('project', AbortSignal.timeout(2000))).rejects.toThrow()
  } finally { rmSync(root, { recursive: true }) }
})

test('web lookup only when enabled; duplicate requests share the same response and never follow links', async () => {
  let calls = 0
  const book = await Library.open(import.meta.dirname, true, async url => {
    expect(new URL(url).hostname).toBe('api.duckduckgo.com')
    calls++
    return Response.json({ AbstractText: 'Source text', AbstractURL: 'https://example.org/' })
  })
  const signal = AbortSignal.timeout(2000)
  await expect(book.search('https://example.org/send', signal)).rejects.toThrow()
  const [a, b] = await Promise.all([book.search('cinematic framing', signal), book.search('cinematic framing', signal)])
  expect(a).toContain('Source text')
  expect(a).toEqual(b)
  expect(calls).toBe(1)
})
