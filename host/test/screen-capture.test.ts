import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  SCREEN_CAPTURE_DIR_NAME,
  SCREEN_CAPTURE_INLINE_LIMIT_BYTES,
  splitScreenDictationBlocks,
} from '#shared/protocol/screen-dictation.ts'
import { appendScreenDictationContext, resolveScreenCaptures } from '../src/voice/screen-capture.ts'

describe('host screen-dictation payload injection', () => {
  it('inlines small metadata.txt and strips cleanly back to prose', () => {
    const base = mkdtempSync(join(tmpdir(), 'hobkin-host-sc-'))
    try {
      const id = '20261217-091022-a3f8c201'
      const dir = join(base, SCREEN_CAPTURE_DIR_NAME, id)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const metadata = [
        `capture_id: ${id}`,
        'fps: 1.0',
        'frames: 2',
        '[00:00.2 - 00:02.0] "Look at this button"',
        '  00:00.0 | mouse=(960, 540) | /tmp/0001.webp',
        '  00:01.0 | mouse=(980, 545) | /tmp/0002.webp',
      ].join('\n')
      writeFileSync(join(dir, 'metadata.txt'), metadata, { mode: 0o600 })

      const result = appendScreenDictationContext('Look at this button', [id], base)
      assert.equal(result.attachedCount, 1)
      assert.match(result.text, /<screen-dictation metadata=".*metadata\.txt" frames="2">/)
      assert.ok(result.text.includes('0001.webp'))
      assert.ok(result.text.includes('0002.webp'))

      const split = splitScreenDictationBlocks(result.text)
      assert.equal(split.text, 'Look at this button')
      assert.equal(split.captures.length, 1)
      assert.equal(split.captures[0]!.frames, 2)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('uses path-only reference when metadata.txt exceeds the inline cap', () => {
    const base = mkdtempSync(join(tmpdir(), 'hobkin-host-sc-large-'))
    try {
      const id = '20261217-091500-cafebabe'
      const dir = join(base, SCREEN_CAPTURE_DIR_NAME, id)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const lines = [`capture_id: ${id}`, 'frames: 120']
      for (let i = 1; i <= 120; i++) {
        lines.push(`  00:${String(i).padStart(2, '0')}.0 | mouse=(960, 540) | /var/folders/x/screenshots/${String(i).padStart(4, '0')}.webp`)
      }
      const huge = lines.join('\n')
      assert.ok(Buffer.byteLength(huge, 'utf8') > SCREEN_CAPTURE_INLINE_LIMIT_BYTES)
      writeFileSync(join(dir, 'metadata.txt'), huge, { mode: 0o600 })

      const result = appendScreenDictationContext('Check the flow', [id], base)
      assert.equal(result.attachedCount, 1)
      assert.match(result.text, /Read metadata\.txt at the path above/)
      assert.ok(!result.text.includes('0120.webp'))
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('falls back to path-only reference when inlining metadata would push a long transcription past budget', () => {
    const base = mkdtempSync(join(tmpdir(), 'hobkin-host-sc-budget-'))
    try {
      const id = '20261217-091600-beefcafe'
      const dir = join(base, SCREEN_CAPTURE_DIR_NAME, id)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const lines = [`capture_id: ${id}`, 'frames: 20']
      for (let i = 1; i <= 20; i++) {
        lines.push(`  00:${String(i).padStart(2, '0')}.0 | mouse=(960, 540) | /tmp/screenshots/${String(i).padStart(4, '0')}.webp`)
      }
      const metadata = lines.join('\n')
      assert.ok(Buffer.byteLength(metadata, 'utf8') < SCREEN_CAPTURE_INLINE_LIMIT_BYTES)
      writeFileSync(join(dir, 'metadata.txt'), metadata, { mode: 0o600 })

      const transcript = `[Transcribed audio] ${'a'.repeat(32_000)}`
      const result = appendScreenDictationContext(transcript, [id], base, { maxChars: 32_768, maxBytes: 65_536 })
      assert.equal(result.attachedCount, 1)
      assert.ok(result.text.length <= 32_768, `expected <= 32768 chars, got ${result.text.length}`)
      assert.match(result.text, /Read metadata\.txt at the path above/)
      assert.ok(!result.text.includes('0020.webp'))
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('rejects invalid capture IDs and symlinked metadata files', () => {
    const base = mkdtempSync(join(tmpdir(), 'hobkin-host-sc-sec-'))
    try {
      const root = join(base, SCREEN_CAPTURE_DIR_NAME)
      const id = '20261217-091500-12345678'
      const dir = join(root, id)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const secret = join(base, 'secret.txt')
      writeFileSync(secret, 'do-not-read', { mode: 0o600 })
      symlinkSync(secret, join(dir, 'metadata.txt'))

      const resolved = resolveScreenCaptures(['../etc/passwd', id, 'not-valid'], base)
      assert.deepEqual(resolved, [])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})
