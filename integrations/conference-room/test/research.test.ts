import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { Library } from '../research.ts'
import { projectFixture } from './project-fixture.ts'

const webProject = projectFixture()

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
    const hidden = join(root, '.private')
    mkdirSync(hidden)
    await expect(Library.open(hidden, false)).rejects.toThrow('private directory')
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
  const book = await Library.open(webProject, true, async url => {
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

const read = (book: Library, files: string | string[], focus: string) => book.read([files].flat(), focus, AbortSignal.timeout(2000))

async function project<T>(files: Record<string, string | Buffer>, use: (book: Library, folder: string) => Promise<T>) {
  const root = mkdtempSync(join(tmpdir(), 'library-'))
  try {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(root, file, '..'), { recursive: true })
      writeFileSync(join(root, file), text)
    }
    return await use(await Library.open(root, false), root)
  } finally { rmSync(root, { recursive: true }) }
}

test('an agent’s memory and lists of contacts are neither listed nor read; code and documents about them are', async () => {
  const closed = ['MEMORY.md', 'memory/today.md', 'agent-memory.md', 'docs/contacts.json', 'src/contact.ts', 'settings.local.json', 'docs/secrets.md']
  const open = ['docs/memory-management.md', 'src/memory/heap.rs', 'src/contacts/form.tsx']
  await project(Object.fromEntries([...closed, ...open].map(file => [file, 'words of ' + file])), async book => {
    expect(book.index('memory contacts').sort()).toEqual([...open].sort())
    for (const file of closed) await expect(read(book, file, 'words')).rejects.toThrow('listed')
    expect(await read(book, open, 'words')).toContain('1: words of src/memory/heap.rs')
  })
})

test('details are taken out where they stand, a line about a secret goes as a whole, and neither can be cited', async () => {
  const text = ['Ask robin@team.example or 204-555-0123 about the ask-user-question list.', 'const password = read()', '-----BEGIN PRIVATE KEY-----', 'AAAAB3Nza', '-----END PRIVATE KEY-----', 'After the key.'].join('\n')
  await project({ 'notes.md': text }, async book => {
    for (const focus of ['anything', 'line 1']) {
      const result = await read(book, 'notes.md', focus)
      expect(result).toContain('1: Ask [withheld] or [withheld] about the ask-user-question list.\n')
      expect(result).toContain('6: After the key.\n')
      expect(result).not.toMatch(/robin|555|password|AAAAB3/)
    }
    // Someone who asks for the lines themselves is told which ones stay closed.
    expect(await read(book, 'notes.md', 'lines 2-5')).toContain('\n2: [withheld]\n3: [withheld]\n4: [withheld]\n5: [withheld]\n')
    expect(book.quote('notes.md:2')).toBeUndefined()
    expect(book.quote('notes.md:4')).toBeUndefined()
    expect(book.quote('notes.md:6')).toBe('After the key.')
  })
})

test('a long line is searched and read to its end, in pieces that can each be cited', async () => {
  const long = Array.from({ length: 700 }, (_, i) => i === 600 ? 'needle' : `word${i}`).join(' ')
  await project({ 'data.ts': `const before = 1\nconst text = '${long}'\nconst after = 2` }, async book => {
    const found = await read(book, 'data.ts', 'needle')
    const [, at] = /^2@(\d+): .*\bneedle\b/m.exec(found) ?? []
    expect(Number(at)).toBeGreaterThan(3000)
    expect(book.quote(`data.ts:2@${at}`)).toContain('needle')
    // What was shown of a line stands for the line, until its beginning was shown.
    expect(book.quote('data.ts:2')).toStartWith("const text = 'word0")
    const whole = await read(book, 'data.ts', 'line 2')
    const pieces = [...whole.matchAll(/^2(?:@\d+)?: (.*)$/gm)].map(m => m[1])
    expect(pieces.join(' ').replace(/\s+/g, ' ')).toBe(`const text = '${long}'`)
    expect(pieces.every(piece => piece.length <= 260)).toBe(true)
    expect(whole).toContain('\n3: const after = 2\n')
    const middle = await read(book, 'data.ts', `line 2@${at}`)
    expect(middle).toStartWith(`\ndata.ts\n2@${at}: `)
    expect(middle).toContain('needle')
  })
  // A break between a secret's name and its value does not open the value, and the rest of the line stays readable.
  await project({ 'config.json': `{ "about" : "${'x'.repeat(230)}", "password" : { "is" : "hunter2hunter2" }, "after" : "${'word '.repeat(80)}" }` }, async book => {
    const line = await read(book, 'config.json', 'line 1')
    expect(line).not.toContain('hunter2')
    expect(line).toContain('word word')
  })
  // Without a space to break at, nothing is lost either.
  await project({ 'one.json': JSON.stringify({ key: 'x'.repeat(1500) + 'the end' }) }, async book => {
    const pieces = [...(await read(book, 'one.json', 'line 1')).matchAll(/^1(?:@\d+)?: (.*)$/gm)].map(m => m[1])
    expect(pieces.join('')).toBe(JSON.stringify({ key: 'x'.repeat(1500) + 'the end' }))
  })
})

test('every part of a file can be read, and each answer says how to go on', async () => {
  const lines = Array.from({ length: 1501 }, (_, i) => i % 10 === 9 ? '' : `line ${i + 1} of the plan`)
  await project({ 'PLAN.md': lines.join('\n'), 'short.md': 'one\n\ntwo' }, async book => {
    const first = await read(book, 'PLAN.md', 'nothing like it')
    expect(first.length).toBeLessThan(3400)
    const seen = new Map<string, string>()
    let focus = /focus "(line \d+)"/.exec(first)?.[1]
    for (let turn = 0; focus && turn < 20; turn++) {
      const part = await read(book, 'PLAN.md', focus)
      expect(part.length).toBeLessThan(12_400)
      for (const [, n, text] of part.matchAll(/^(\d+): (.*)$/gm)) seen.set(n, text)
      focus = /focus "(line \d+)"/.exec(part)?.[1]
      if (!focus) expect(part).toContain('[The file ends at line 1501.]')
    }
    for (const [, n, text] of first.matchAll(/^(\d+): (.*)$/gm)) seen.set(n, text)
    expect([...seen].sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual(lines.flatMap((line, i) => line ? [[String(i + 1), line]] : []))
    expect(book.quote('PLAN.md:1234')).toBe('line 1234 of the plan')
    // Exactly the lines that were asked for.
    expect([...(await read(book, 'PLAN.md', 'please show lines 101-104')).matchAll(/^(\d+):/gm)].map(m => m[1])).toEqual(['101', '102', '103', '104'])
    expect(await read(book, 'PLAN.md', 'lines 104 to 101')).toContain('\nPLAN.md\n104: line 104 of the plan\n')
    expect(await read(book, 'PLAN.md', 'line 1502')).toBe('\nPLAN.md\n[The file ends at line 1501.]\n')
    for (const focus of ['PLAN.md line 1234', 'Line 1234.']) expect(await read(book, 'PLAN.md', focus)).toStartWith('\nPLAN.md\n1234: line 1234 of the plan\n')
    // Words about a line are still words.
    expect(await read(book, 'PLAN.md', 'how line 900 fits the plan')).toStartWith('\nPLAN.md\n1: line 1 of the plan\n')
    // A file that is shown whole needs no advice.
    expect(await read(book, 'short.md', 'anything')).toBe('\nshort.md\n1: one\n3: two\n')
    // Several files share the room for one answer.
    expect((await read(book, ['PLAN.md', 'short.md'], 'line 1')).length).toBeLessThan(6800)
  })
})

test('a file beyond the reading limit says so, and a character cut at the limit is left off', async () => {
  const text = Buffer.concat([Buffer.from('x\n'.repeat(262_143) + 'y'), Buffer.from('é'.repeat(50_000))])
  await project({ 'big.txt': text }, async book => {
    const end = await read(book, 'big.txt', 'line 262144')
    expect(end).toContain('\n262144: y\n')
    expect(end).toContain('[Only the first 512 KB can be read, up to line 262144.]')
    expect(end).not.toContain('\ufffd')
  })
})
