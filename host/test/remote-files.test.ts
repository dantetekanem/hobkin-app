import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ChatItem } from '#shared/remote/messaging.ts'
import { RemoteContents } from '../src/remote/contents.ts'
import { RemoteFiles, RemoteFileTransfers } from '../src/remote/files.ts'
import type { PhoneSeat } from '../src/remote/phone.ts'
import { fixtureMac } from './remote-relay.ts'

const TRANSFER_1 = '22222222-2222-4222-8222-222222222222'
const TRANSFER_2 = '33333333-3333-4333-8333-333333333333'
const PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082',
  'hex',
)

function makeSyntheticPdf(extraBytes = 0): Buffer {
  const header = '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n'
  const body = extraBytes > 0 ? `% ${'A'.repeat(extraBytes)}\n` : ''
  const footer = '%%EOF\n'
  return Buffer.from(header + body + footer, 'utf8')
}

test('authorized PDFs and images in visible chat messages become opaque capability tokens without leaking host paths', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-remote-files-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const docs = join(root, 'Docs')
  const ssh = join(root, '.ssh')
  const hobkinDir = join(root, '.hobkin')
  mkdirSync(docs, { recursive: true })
  mkdirSync(ssh, { recursive: true })
  mkdirSync(hobkinDir, { recursive: true })

  const pdfPath = join(docs, 'Quarterly Report.pdf')
  const pngPath = join(docs, 'chart.png')
  const execPath = join(docs, 'run.sh')
  const secretKey = join(ssh, 'id_ed25519')
  const vaultFile = join(hobkinDir, 'config.json')
  const pdfBytes = makeSyntheticPdf(20_000)

  writeFileSync(pdfPath, pdfBytes)
  writeFileSync(pngPath, PNG_BYTES)
  writeFileSync(execPath, '#!/bin/sh\necho hi\n')
  chmodSync(execPath, 0o755)
  writeFileSync(secretKey, 'PRIVATE KEY DATA')
  writeFileSync(vaultFile, '{"token":"secret"}')

  const files = new RemoteFiles({ home: root })
  const messageText = [
    'Here is your report:',
    `[Quarterly Report](file://${encodeURI(pdfPath)})`,
    '',
    `![Architecture](${pngPath})`,
    '',
    `Ignored executable: ${execPath}`,
    `Ignored secret: ${secretKey}`,
    `Ignored config: ${vaultFile}`,
  ].join('\n')

  const contents = new RemoteContents({
    snapshot: () => ({ messages: [{ id: 'm1', role: 'assistant', content: messageText }] }),
    mainThread: () => 't1',
    activity: () => [],
    readHobkin: async () => ({ hobkin: {} as never, turns: [] }),
    readLaunch: async () => ({ id: 'launch', tiers: [], folders: [] }),
    changed: () => {},
    files,
  })

  const [item] = contents.read('chat/main')!.items as readonly ChatItem[]
  assert.ok(item)
  assert.equal(item.files?.length, 2, 'only the PDF and PNG are authorized')
  const pdfFile = item.files!.find((f) => f.kind === 'pdf')!
  const imgFile = item.files!.find((f) => f.kind === 'image')!
  assert.equal(pdfFile.name, 'Quarterly Report.pdf')
  assert.equal(pdfFile.mime, 'application/pdf')
  assert.equal(pdfFile.bytes, pdfBytes.length)
  assert.equal(imgFile.name, 'chart.png')
  assert.equal(imgFile.mime, 'image/png')
  assert.equal(imgFile.bytes, PNG_BYTES.length)

  assert.ok(item.text.includes(`[Quarterly Report](hobkin-file://${pdfFile.id})`))
  assert.ok(item.text.includes(`![Architecture](hobkin-file://${imgFile.id})`))
  assert.ok(!item.text.includes(root), 'no real Mac path ever crosses the wire')
  assert.ok(!item.text.includes('id_ed25519') || item.text.includes('[path]'))
  assert.equal(files.authorizePath(execPath), null, 'executables are refused')
  assert.equal(files.authorizePath(secretKey), null, 'ssh keys are refused')
  assert.equal(files.authorizePath(vaultFile), null, 'hobkin config is refused')
})

test('authorized files transfer over E2EE in paced chunks with SHA-256 verification and unauthorized ids are denied', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-remote-transfer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const pdfPath = join(root, 'handoff-report.pdf')
  const pdfBytes = makeSyntheticPdf(24_000) // 3+ chunks of 8 KiB
  const expectedHash = createHash('sha256').update(pdfBytes).digest('hex')
  writeFileSync(pdfPath, pdfBytes)

  const files = new RemoteFiles({ home: root })
  const authorized = files.authorizePath(pdfPath)
  assert.ok(authorized)

  const seat: PhoneSeat = {
    read: () => ({ items: [], start: true }),
    rows: (rows) => [...rows],
    markRead: async () => {},
    seen: async () => {},
    files,
  }
  const { phone } = await fixtureMac(t, { seat: { phone: seat } })
  const session = await (await phone().call()).live()

  // 1. Unauthorized file_id is denied without leaking bytes.
  session.send({ type: 'file_request', transfer_id: TRANSFER_1, file_id: '0000000000000000' })
  const denied = await session.next('file_error', (m) => m.transfer_id === TRANSFER_1)
  assert.equal(denied.error_code, 'denied')

  // 2. Authorized file_id streams ordered chunks, verifies SHA-256, and matches exact bytes.
  session.send({ type: 'file_request', transfer_id: TRANSFER_2, file_id: authorized.id })
  const chunks: Buffer[] = []
  let total = 0
  let finalSha = ''
  for (let expected = 0; ; expected++) {
    const chunk = await session.next('file_chunk', (m) => m.transfer_id === TRANSFER_2 && m.index === expected)
    total = Number(chunk.total)
    chunks.push(Buffer.from(String(chunk.data_b64), 'base64'))
    session.send({ type: 'file_ack', transfer_id: TRANSFER_2, index: expected })
    if (expected === total - 1) {
      finalSha = String(chunk.sha256)
      break
    }
  }
  assert.ok(total >= 3)
  const assembled = Buffer.concat(chunks)
  assert.equal(assembled.length, pdfBytes.length)
  assert.equal(finalSha, expectedHash)
  assert.equal(createHash('sha256').update(assembled).digest('hex'), expectedHash)
})

test('paced file transfers enforce the 8-chunk in-flight window and stop on cancel', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-remote-pace-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pdfPath = join(root, 'big.pdf')
  writeFileSync(pdfPath, makeSyntheticPdf(120_000)) // ~15 chunks

  const files = new RemoteFiles({ home: root })
  const authorized = files.authorizePath(pdfPath)!
  const sent: Record<string, unknown>[] = []
  const abort = new AbortController()
  const transfers = new RemoteFileTransfers({
    lease: '11111111-1111-4111-8111-111111111111',
    signal: abort.signal,
    files,
    send: (msg) => void sent.push(msg),
    now: () => 1_000,
    later: () => () => {},
  })

  transfers.request(TRANSFER_1, authorized.id)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(sent.length, 8, 'stops at 8 unacknowledged chunks')
  transfers.ack(TRANSFER_1, 3)
  assert.equal(sent.length, 12, 'acks advance the window')
  transfers.cancel(TRANSFER_1)
  transfers.ack(TRANSFER_1, 11)
  assert.equal(sent.length, 12, 'cancel stops further chunks')
})
