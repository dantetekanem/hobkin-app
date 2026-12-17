import { expect, test } from 'bun:test'
import type { BlogIllustrationResult } from '#shared/protocol/blog-illustration.ts'
import { illustrationSubmit } from '../src/features/chat/illustration-submit.ts'

test('only a trusted non-repeating submit can send an exact illustration request, once at a time', async () => {
  const request = '/illustrate /my-blog :: Draw the cover'
  const forwarded: string[] = []
  let finish: (result: BlogIllustrationResult) => void = () => {}
  const result = new Promise<BlogIllustrationResult>(resolve => { finish = resolve })
  const submit = illustrationSubmit(input => { forwarded.push(input); return result })
  const user = { isTrusted: true }
  expect(await submit({ isTrusted: false }, request, false)).toBeNull()
  expect(await submit({ ...user, repeat: true }, request, false)).toBeNull()
  expect(await submit(user, 'Start Antigravity for the blog illustration', false)).toBeNull()
  await expect(submit(user, request, true)).rejects.toThrow('/illustrate')
  expect(forwarded).toEqual([])
  const first = submit(user, request, false)
  expect(await submit(user, request, false)).toBeNull()
  expect(forwarded).toEqual([request])
  const started = { id: 'deadbeef', run: 'hobkin:deadbeef:1' }
  finish(started)
  expect(await first).toEqual(started)
})
