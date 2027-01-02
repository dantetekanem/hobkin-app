import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { reviewFolder, targetOfReviewId } from '#shared/review/ids.ts'
import { descriptionHandlers, isTrustedGitHubImageUrl, pinnedFetch, type DescriptionSeat } from '../src/review/description.ts'

const PULL = 'https://github.com/example/app/pull/200'
const DESCRIPTION = [
  'Adds the enemy turn model.',
  '',
  '## How to test',
  '1. Run `bun test`.',
  '',
  '<img width="800" alt="The turn" src="https://github.com/user-attachments/assets/77">',
  '![raw](https://raw.githubusercontent.com/example/app/main/diagram.png)',
  '![asset](https://github.githubassets.com/images/badge.png)',
  '![chart](https://example.com/chart.png)',
].join('\n')

/** A home of its own, a review that has the description above, and a model that answers as asked. */
function seatWith(change: Partial<DescriptionSeat> = {}, description: string | null = DESCRIPTION) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-description-'))
  const asked: { system: string; prompt: string }[] = []
  const seat: DescriptionSeat = {
    root,
    review: async () => ({ title: 'Model the enemy turn', description }),
    ask: async ({ system, prompt }) => {
      asked.push({ system, prompt })
      return 'The enemy picks its best action and always ends its turn.\n\n![The turn](<https://github.com/user-attachments/assets/77>)'
    },
    guidance: async () => 'Say the answer first.',
    resolve: async () => ['93.184.216.34'],
    ...change,
  }
  return { root, seat, asked, handlers: descriptionHandlers(seat), done: () => rmSync(root, { recursive: true, force: true }) }
}

test('Make it brief asks the model once with the brief guidance and the description as data, and keeps the answer in the home', async () => {
  const { root, handlers, asked, done } = seatWith()
  try {
    const first = await handlers['review.description-brief']!({ id: PULL })
    assert.equal(first.cached, false)
    assert.match(first.text, /^The enemy picks its best action/)
    assert.equal(asked.length, 1)
    assert.match(asked[0]!.system, /^Say the answer first\./)
    assert.match(asked[0]!.system, /Leave out what they do not need while reading: how to test it/)
    assert.match(asked[0]!.prompt, /Model the enemy turn/)
    assert.match(asked[0]!.prompt, /<<<DESCRIPTION\n[\s\S]*## How to test[\s\S]*\nDESCRIPTION>>>/)

    // Kept on this Mac, beside the review's own files, and given again without asking the model.
    const kept = JSON.parse(readFileSync(join(root, 'client', 'reviews', reviewFolder(targetOfReviewId(PULL)!), 'description-brief.json'), 'utf8'))
    assert.equal(kept.text, first.text)
    const again = await handlers['review.description-brief']!({ id: PULL })
    assert.deepEqual([again.text, again.at, again.cached, asked.length], [first.text, first.at, true, 1])

    // Asked anew, it asks the model again.
    const anew = await handlers['review.description-brief']!({ id: PULL, again: true })
    assert.equal(anew.cached, false)
    assert.equal(asked.length, 2)
  } finally {
    done()
  }
})

test('a description that changed is made brief anew, and a brief wrapped in a fence is unwrapped', async () => {
  let description = DESCRIPTION
  let asked = 0
  const { handlers, done } = seatWith({
    review: async () => ({ title: 'Model the enemy turn', description }),
    ask: async () => {
      asked += 1
      return '```markdown\nShorter now.\n```'
    },
  })
  try {
    assert.equal((await handlers['review.description-brief']!({ id: PULL })).text, 'Shorter now.')
    description = `${DESCRIPTION}\n\nOne more line.`
    assert.equal((await handlers['review.description-brief']!({ id: PULL })).cached, false)
    assert.equal(asked, 2)
  } finally {
    done()
  }
})

test('with no description, or no model to ask, Make it brief says so plainly', async () => {
  const empty = seatWith({}, '')
  const none = seatWith({ ask: async () => null })
  try {
    await assert.rejects(async () => empty.handlers['review.description-brief']!({ id: PULL }), /no description to make brief/)
    await assert.rejects(async () => none.handlers['review.description-brief']!({ id: PULL }), /no mid tier model/)
  } finally {
    empty.done()
    none.done()
  }
})

/** A fetch that answers each address from a table, and the calls it got. */
function web(table: Record<string, { status?: number; type?: string; body?: string; location?: string }>) {
  const calls: { url: string; auth: string | null }[] = []
  const fetch: DescriptionSeat['fetch'] = async (url, init) => {
    const headers = new Headers(init?.headers)
    calls.push({ url, auth: headers.get('authorization') })
    const answer = table[url]
    if (!answer) return new Response('missing', { status: 404 })
    const out = new Headers()
    if (answer.type) out.set('content-type', answer.type)
    if (answer.location) out.set('location', answer.location)
    return new Response(answer.body ?? null, { status: answer.status ?? 200, headers: out })
  }
  return { fetch, calls }
}

test("an image the description shows comes back as a data address for trusted GitHub hosts, with the user's token never leaving GitHub, while untrusted external URLs are rejected by default", async () => {
  const signed = 'https://private-user-images.githubusercontent.com/77.png?jwt=x'
  const raw = 'https://raw.githubusercontent.com/example/app/main/diagram.png'
  const asset = 'https://github.githubassets.com/images/badge.png'
  const { fetch, calls } = web({
    'https://github.com/user-attachments/assets/77': { status: 302, location: signed },
    [signed]: { type: 'image/png', body: 'PNG' },
    [raw]: { type: 'image/png', body: 'RAW' },
    [asset]: { type: 'image/png', body: 'ASSET' },
    'https://example.com/chart.png': { type: 'image/png', body: 'CHART' },
  })
  const resolvedHosts: string[] = []
  const { handlers, done } = seatWith({
    fetch,
    token: async () => 'gho_secret',
    resolve: async (host) => {
      resolvedHosts.push(host)
      return ['93.184.216.34']
    },
  })
  try {
    assert.equal(isTrustedGitHubImageUrl('https://github.com/user-attachments/assets/77'), true)
    assert.equal(isTrustedGitHubImageUrl(signed), true)
    assert.equal(isTrustedGitHubImageUrl(asset), true)
    assert.equal(isTrustedGitHubImageUrl('http://github.com/a.png'), false)
    assert.equal(isTrustedGitHubImageUrl('https://evilgithub.com/a.png'), false)
    assert.equal(isTrustedGitHubImageUrl('https://example.com/chart.png'), false)

    const shown = await handlers['review.description-image']({ id: PULL, url: 'https://github.com/user-attachments/assets/77' })
    assert.equal(shown.data, `data:image/png;base64,${Buffer.from('PNG').toString('base64')}`)
    assert.deepEqual(calls, [
      { url: 'https://github.com/user-attachments/assets/77', auth: 'token gho_secret' },
      { url: signed, auth: null },
    ])

    await handlers['review.description-image']({ id: PULL, url: raw })
    assert.deepEqual(calls.at(-1), { url: raw, auth: 'token gho_secret' })

    await handlers['review.description-image']({ id: PULL, url: asset })
    assert.deepEqual(calls.at(-1), { url: asset, auth: null })

    // Untrusted external image URL is rejected cleanly by default with zero DNS lookups and zero fetches.
    await assert.rejects(
      async () => handlers['review.description-image']({ id: PULL, url: 'https://example.com/chart.png' }),
      /External image addresses are not fetched automatically/,
    )
    assert.equal(resolvedHosts.includes('example.com'), false, 'must not perform DNS lookup for rejected external URL')
    assert.equal(calls.length, 4)

    // Explicit allowExternal: true fetches and caches the external image without sending the GitHub token.
    await handlers['review.description-image']({ id: PULL, url: 'https://example.com/chart.png', allowExternal: true })
    assert.deepEqual(calls.at(-1), { url: 'https://example.com/chart.png', auth: null })
    // Asked again with allowExternal: true, it is served from cache.
    await handlers['review.description-image']({ id: PULL, url: 'https://example.com/chart.png', allowExternal: true })
    assert.equal(calls.length, 5)
    // A default request without allowExternal: true is still refused even after an opted-in call cached it.
    await assert.rejects(
      async () => handlers['review.description-image']({ id: PULL, url: 'https://example.com/chart.png' }),
      /External image addresses are not fetched automatically/,
    )
  } finally {
    done()
  }
})

test('a GitHub URL redirecting to an untrusted third-party host is rejected by default', async () => {
  const { fetch, calls } = web({
    'https://github.com/user-attachments/assets/77': { status: 302, location: 'https://tracker.evil.example/pixel.png' },
    'https://tracker.evil.example/pixel.png': { type: 'image/png', body: 'TRACK' },
  })
  const { handlers, done } = seatWith({ fetch })
  try {
    await assert.rejects(
      async () => handlers['review.description-image']({ id: PULL, url: 'https://github.com/user-attachments/assets/77' }),
      /External image addresses are not fetched automatically/,
    )
    assert.deepEqual(calls, [{ url: 'https://github.com/user-attachments/assets/77', auth: null }])
  } finally {
    done()
  }
})

test('image requests require an approved public resolution before transport', async () => {
  const { fetch, calls } = web({})
  const { handlers, done } = seatWith({ fetch, resolve: async () => [] })
  try {
    await assert.rejects(async () => handlers['review.description-image']({ id: PULL, url: 'https://github.com/user-attachments/assets/77' }), /public network/)
    await assert.rejects(async () => handlers['review.description-image']({ id: PULL, url: 'https://example.com/chart.png', allowExternal: true }), /public network/)
    assert.equal(calls.length, 0)
  } finally {
    done()
  }
})

test('a redirect requires its own approved public resolution', async () => {
  const { fetch, calls } = web({ 'https://example.com/chart.png': { status: 302, location: 'https://images.example/chart.png' } })
  const { handlers, done } = seatWith({ fetch, allowExternal: true, resolve: async (host) => host === 'example.com' ? ['93.184.216.34'] : [] })
  try {
    await assert.rejects(async () => handlers['review.description-image']({ id: PULL, url: 'https://example.com/chart.png' }), /public network/)
    assert.equal(calls.length, 1)
  } finally {
    done()
  }
})

test('an image the description does not show, or an answer that is not an image, is refused', async () => {
  const { fetch, calls } = web({ 'https://github.githubassets.com/images/badge.png': { type: 'text/html', body: '<html>' } })
  const { handlers, done } = seatWith({ fetch })
  try {
    await assert.rejects(async () => handlers['review.description-image']({ id: PULL, url: 'https://evil.example/steal' }), /not in this pull request's description/)
    assert.equal(calls.length, 0)
    await assert.rejects(async () => handlers['review.description-image']({ id: PULL, url: 'https://github.githubassets.com/images/badge.png' }), /not an image/)
  } finally {
    done()
  }
})

test('a streamed image without Content-Length aborts as soon as it exceeds 8 MiB instead of buffering unboundedly', async () => {
  let chunksPulled = 0
  let cancelled = false
  const chunk = new Uint8Array(1024 * 1024) // 1 MiB per chunk
  const fetch: DescriptionSeat['fetch'] = async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1
        if (chunksPulled > 50) {
          controller.close()
          return
        }
        controller.enqueue(chunk)
      },
      cancel() {
        cancelled = true
      },
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'image/png' } })
  }
  const { handlers, done } = seatWith({ fetch })
  try {
    await assert.rejects(
      async () => handlers['review.description-image']({ id: PULL, url: 'https://github.githubassets.com/images/badge.png' }),
      /too large/,
    )
    assert.equal(cancelled, true, 'oversized response stream must be cancelled')
    assert.ok(chunksPulled <= 10, `expected early abort near 8 MiB, pulled ${chunksPulled} MiB`)
  } finally {
    done()
  }
})

test('pinnedFetch connects directly to the pre-validated IP without performing a second DNS lookup', async () => {
  let seenHost: string | undefined
  const server = http.createServer((req, res) => {
    seenHost = req.headers.host
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(Buffer.from('PINNED-PNG'))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  try {
    const url = new URL(`http://dns-rebind.invalid:${address.port}/chart.png`)
    const response = await pinnedFetch(url, ['127.0.0.1'], { headers: { accept: 'image/*' } })
    assert.equal(response.status, 200)
    assert.equal(seenHost, `dns-rebind.invalid:${address.port}`)
    assert.equal(await response.text(), 'PINNED-PNG')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
