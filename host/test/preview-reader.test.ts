import assert from 'node:assert/strict'
import { renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { FileRead } from '#shared/protocol/files.ts'
import { readPreview, type FileAccess } from '../src/files.ts'
import { PreviewReader } from '../src/preview-reader.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

test('file.read reopens an unchanged image without resending it; replacement, redirects and errors stay authoritative', { timeout: 30000 }, async (t) => {
  const root = temporaryDirectory(t)
  const path = join(root, 'preview.dat')
  const other = join(root, 'replacement.dat')
  const alias = join(root, 'link')
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 1])
  writeFileSync(path, bytes)
  symlinkSync(path, alias)
  const host = await hostFor(t, { integrationFolder: [] })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  const read = (known?: string) => client.run<FileRead>('file.read', { path: alias, known })
  const first = await read()
  assert.equal(first.kind, 'image')
  assert.equal(first.type, 'image/jpeg')
  assert.ok(first.version)
  assert.match(first.version, /^[a-f0-9]{64}$/)
  assert.deepEqual(await read(first.version), { kind: 'unchanged', version: first.version })
  assert.equal((await client.command('file.read', { path, known: 'not a version' })).ok, false)

  writeFileSync(other, Buffer.from([0xff, 0xd8, 0xff, 2]))
  renameSync(other, path)
  const changed = await read(first.version)
  assert.equal(changed.kind, 'image')
  assert.ok(changed.version)
  assert.notEqual(changed.version, first.version)
  assert.notEqual(changed.url, first.url)
  writeFileSync(path, bytes)
  const overwritten = await read(changed.version)
  assert.equal(overwritten.kind, 'image')
  assert.equal(overwritten.url, first.url)
  unlinkSync(alias)
  writeFileSync(other, 'not a picture')
  symlinkSync(other, alias)
  assert.equal((await read(first.version)).kind, 'text')
  unlinkSync(other)
  const refused = await client.command('file.read', { path: alias, known: first.version })
  assert.equal(refused.ok, false)
  if (!refused.ok) {
    assert.equal(refused.error.code, 'unavailable')
    assert.match(refused.error.message, /no file/i)
  }
})

test('validation checks the open descriptor, reads no unchanged bytes and never stamps a racing write', async (t) => {
  const path = join(temporaryDirectory(t), 'actual.jpg')
  const bytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(9000)])
  writeFileSync(path, bytes)
  let read = 0
  let closes = 0
  let replace = false
  const io: FileAccess = {
    realpath, stat,
    async open(path, flags) {
      const file = await open(path, flags)
      return {
        stat: options => file.stat(options),
        async read(buffer, offset, length, position) {
          const result = await file.read(buffer, offset, length, position)
          read += result.bytesRead
          if (replace && position === 0) writeFileSync(path, bytes.subarray(0, 8100))
          return result
        },
        close() { closes++; return file.close() },
      }
    },
  }
  const first = await readPreview(path, undefined, io)
  assert.equal(first.kind, 'image')
  assert.ok(first.version)
  assert.equal(read, bytes.length)
  assert.equal((await readPreview(path, first.version, io)).kind, 'unchanged')
  assert.equal(read, bytes.length, 'only the initial read touched the image body')
  replace = true
  const raced = await readPreview(path, undefined, io)
  assert.equal(raced.kind, 'image')
  assert.equal(raced.version, undefined)
  assert.equal(closes, 3)
})

test('one worker matches concurrent reads to their paths and rejects pending reads on close', async (t) => {
  const root = temporaryDirectory(t)
  const reader = new PreviewReader()
  afterTest(t, () => reader.close())
  const paths = ['a', 'b', 'c'].map(name => join(root, name))
  for (const path of paths) writeFileSync(path, path)
  const files = await Promise.all(paths.map(path => reader.read(path)))
  assert.deepEqual(files.map(file => file.kind === 'text' && file.text), paths)
  const pending = paths.map(path => reader.read(path))
  reader.close()
  await Promise.all(pending.map(read => assert.rejects(read, /closing/)))
  await assert.rejects(reader.read(paths[0]!), /closing/)
})
