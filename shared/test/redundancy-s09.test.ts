import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { checkArguments } from '#shared/commands/registry.ts'
import { dashboardOf } from '#shared/autoresearch/dashboard.ts'
import { parseLog } from '#shared/autoresearch/log.ts'
import { experimentRow } from '#shared/autoresearch/rows.ts'
import { redactEntry, referencedNames, scrubText, writtenSecrets } from '#shared/integrations/redact.ts'
import { applyActivity, diffActivity, type JobActivity } from '#shared/protocol/activity.ts'
import { backgroundImageCss, contrast, luminance, readableInk, readablePalette, type Palette } from '#shared/protocol/appearance.ts'
import { applyMessageOps, diffMessages } from '#shared/protocol/message-ops.ts'
import { ratesOf, type MetricsDay } from '#shared/protocol/metrics.ts'
import { decodeOccurrences, remindersOf } from '#shared/protocol/reminders.ts'
import { partCss } from '#shared/protocol/theme-parts.ts'
import { imageVeil } from '#shared/protocol/theme-sheet.ts'
import { sameThemeStyle, themeStyleProblems, type ThemeStyle } from '#shared/protocol/theme-style.ts'
import { isUiDriveView } from '#shared/protocol/ui-drive.ts'
import { queueInSight } from '#shared/protocol/work-queue.ts'
import { parseWireObject } from '#shared/remote/canonical.ts'
import { EpochCipher } from '#shared/remote/frames.ts'
import { descriptionImages } from '#shared/review/description.ts'
import { alignRows, cachedAlignRows } from '#shared/review/diff.ts'
import { codeHostOf, learnCodeHosts, targetOfReviewId } from '#shared/review/ids.ts'
import { countNotes, detached, whereInWords, type Note } from '#shared/review/notes.ts'
import { partLines, placeComments, planPlacement, toPlace, type ShownLines } from '#shared/review/placement.ts'
import { cleanProse, isCleanProse } from '#shared/review/prose.ts'
import { pullStacks } from '#shared/review/pull-stacks.ts'
import { buildStress } from '#shared/review/stress.ts'
import type { Review } from '#shared/review/types.ts'
import { uncoveredChanges } from '#shared/review/units.ts'
import { validateReview } from '#shared/review/validate.ts'
import { clampEffort } from '#shared/tiers/tiers.ts'

const DARK_PALETTE: Palette = {
  background: '#0f1117',
  surface: '#171b24',
  text: '#f3f5f8',
  muted: '#a4aec0',
  accent: '#4f8cff',
}

describe('s09 shared redundancy reductions and observational equivalence', () => {
  it('checkArguments uses compiled TypeBox validators and appearance.set avoids double schema check', () => {
    const valid = checkArguments('appearance.set', {
      palette: DARK_PALETTE,
      name: 'Midnight',
      style: {
        colors: { border: '#2a3040' },
        shape: { radius: 8 },
      },
    })
    assert.deepEqual(valid, { ok: true })

    const extraProp = checkArguments('appearance.set', {
      palette: DARK_PALETTE,
      extra: 1,
    })
    assert.equal(extraProp.ok, false)
    assert.ok(extraProp.message.includes('must not have "extra"'))

    const pairRejected = checkArguments('pool.pair', { host: 'root@box', secret: '1234' })
    assert.equal(pairRejected.ok, false)
    assert.ok(!pairRejected.message.includes('secret'))

    // Same-reference sameThemeStyle avoids JSON.stringify completely.
    const style: ThemeStyle = { colors: { border: '#112233' }, shape: { radius: 10 } }
    const origStringify = JSON.stringify
    let stringifyCalls = 0
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls += 1
      return origStringify(...args)
    }) as typeof JSON.stringify
    try {
      assert.equal(sameThemeStyle(style, style), true)
      assert.equal(stringifyCalls, 0)
      assert.equal(sameThemeStyle(style, { shape: { radius: 10 }, colors: { border: '#112233' } }), true)
      assert.ok(stringifyCalls >= 2)
    } finally {
      JSON.stringify = origStringify
    }

    assert.deepEqual(themeStyleProblems(style, DARK_PALETTE), [])
    assert.ok(themeStyleProblems({ unknownSection: true }, DARK_PALETTE).length > 0)
  })

  it('decodeOccurrences caches Intl.DateTimeFormat per timezone and still rejects invalid zones', () => {
    const OrigDTF = Intl.DateTimeFormat
    let dtfConstructions = 0
    const WrappedDTF = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      dtfConstructions += 1
      return new OrigDTF(...args)
    } as unknown as typeof Intl.DateTimeFormat
    WrappedDTF.supportedLocalesOf = OrigDTF.supportedLocalesOf
    Intl.DateTimeFormat = WrappedDTF
    try {
      const entries = Array.from({ length: 40 }, (_, i) => ({
        id: `routine-${i}:2026-12-18`,
        routineId: `routine-${i}`,
        on: '2026-12-18',
        dueAt: '2026-12-18T15:00:00.000Z',
        timezone: 'America/Toronto',
        deliveredAt: '2026-12-18T15:01:00.000Z',
        title: `Reminder ${i}`,
        next: 'Do it',
        status: 'pending-confirmation' as const,
        resolvedAt: null,
      }))
      const decoded1 = decodeOccurrences({ version: 1, entries })
      const decoded2 = decodeOccurrences({ version: 1, entries })
      assert.equal(decoded1.length, 40)
      assert.equal(decoded2.length, 40)
      assert.ok(dtfConstructions <= 1, `expected <=1 Intl.DateTimeFormat construction, got ${dtfConstructions}`)

      // Invalid timezone must still throw RangeError and cause remindersOf to return null.
      const badZone = [{ ...entries[0]!, timezone: 'Mars/Olympus_Mons' }]
      assert.throws(() => decodeOccurrences({ version: 1, entries: badZone }), RangeError)
      assert.equal(remindersOf({ home: '/tmp/home', entries: badZone }), null)
    } finally {
      Intl.DateTimeFormat = OrigDTF
    }
  })

  it('appearance LUT and imageVeil perform zero Math.pow calls while matching exact WCAG values', () => {
    const origPow = Math.pow
    let powCalls = 0
    Math.pow = (...args: [number, number]) => {
      powCalls += 1
      return origPow(...args)
    }
    try {
      assert.equal(readablePalette(DARK_PALETTE)?.background, DARK_PALETTE.background)
      assert.ok(contrast('#ffffff', '#000000') > 20.99)
      assert.equal(luminance('#000000'), 0)
      assert.equal(luminance('#ffffff'), 1)
      const ink = readableInk('#333333', ['#222222', '#111111'])
      assert.ok(contrast(ink, '#222222') >= 4.5)
      const bgCss = backgroundImageCss({ kind: 'photo', id: 'milky-way' }, DARK_PALETTE)
      assert.ok(bgCss.includes('linear-gradient'))

      const pixels: [number, number, number][] = []
      for (let i = 0; i < 1024; i += 1) pixels.push([(i * 17) % 256, (i * 31) % 256, (i * 53) % 256])
      const veil = imageVeil(pixels, DARK_PALETTE, 0.2)
      assert.ok(veil >= 0.2 && veil <= 1)
      // Out-of-range pixel values still match clamped behavior.
      assert.equal(imageVeil([[-10, 300, 128]], DARK_PALETTE, 0), imageVeil([[0, 255, 128]], DARK_PALETTE, 0))
      assert.equal(imageVeil([], DARK_PALETTE, 0.25), 0.25)
      assert.equal(powCalls, 0)
    } finally {
      Math.pow = origPow
    }
  })

  it('diffActivity fuses sameEntry+growthOf so experiment JSON.stringify runs once per changed entry', () => {
    const exp1 = { run: 1, status: 'keep' as const, metric: 42 }
    const exp2 = { run: 1, status: 'keep' as const, metric: 42 }
    const before: JobActivity = {
      j1: [{ id: 't1', kind: 'tool', name: 'run_experiment', output: 'line1', experiment: exp1 }],
    }
    const after: JobActivity = {
      j1: [{ id: 't1', kind: 'tool', name: 'run_experiment', output: 'line1\nline2', experiment: exp2 }],
    }
    const origStringify = JSON.stringify
    let stringifyCalls = 0
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls += 1
      return origStringify(...args)
    }) as typeof JSON.stringify
    try {
      const steps = diffActivity(before, after, { extend: () => true })
      assert.deepEqual(steps, [{ op: 'extend', job: 'j1', id: 't1', field: 'output', add: '\nline2' }])
      // 2 JSON.stringify calls (left.experiment and right.experiment) ONCE, not 4 (twice across sameEntry + growthOf).
      assert.equal(stringifyCalls, 2)
    } finally {
      JSON.stringify = origStringify
    }

    // applyActivity multi-step batch preserves immutability of input `held`.
    const held: JobActivity = { j1: [{ id: 'a', kind: 'assistant', text: 'hi' }] }
    const next = applyActivity(held, [
      { op: 'extend', job: 'j1', id: 'a', field: 'text', add: '!' },
      { op: 'append', job: 'j1', entries: [{ id: 'b', kind: 'assistant', text: 'yo' }] },
      { op: 'update', job: 'j1', entry: { id: 'b', kind: 'assistant', text: 'yo2' } },
    ])
    assert.equal(held.j1![0]!.text, 'hi')
    assert.equal(held.j1!.length, 1)
    assert.equal(next.j1!.length, 2)
    assert.equal(next.j1![0]!.text, 'hi!')
    assert.equal(next.j1![1]!.text, 'yo2')
  })

  it('diffMessages + applyMessageOps handle inserts, removes, updates, and duplicate resets in O(N)', () => {
    const mk = (id: string, content = id) => ({ id, role: 'assistant' as const, content, at: 1 })
    const prev = [mk('m2'), mk('m4'), mk('m6')]
    const next = [mk('m0'), mk('m1'), mk('m2', 'm2-edited'), mk('m3'), mk('m4'), mk('m5'), mk('m7')]
    const ops = diffMessages(prev, next)
    assert.deepEqual(applyMessageOps(prev, ops), next)
    // Duplicate id forces reset even when prev === next.
    const dup = [mk('x'), mk('x')]
    assert.equal(diffMessages(dup, dup)[0]?.op, 'reset')
  })

  it('cleanProse and isCleanProse avoid Array.from on clean ASCII strings and match edge cases', () => {
    const origFrom = Array.from
    let arrayFromCalls = 0
    Array.from = ((...args: Parameters<typeof Array.from>) => {
      arrayFromCalls += 1
      return origFrom(...args)
    }) as typeof Array.from
    try {
      assert.equal(cleanProse('Already clean prose', 40), 'Already clean prose')
      assert.equal(isCleanProse('Already clean prose', 40), true)
      assert.equal(isCleanProse('  dirty  ', 40), false)
      assert.equal(isCleanProse('has\ttab', 40), false)
      assert.equal(isCleanProse('two  spaces', 40), false)
      assert.equal(isCleanProse('has\u200bbidi', 40), false)
      assert.equal(arrayFromCalls, 0)
      // Emoji at exact limit falls through to code-point count.
      assert.equal(isCleanProse('🎉', 1), true)
      assert.equal(isCleanProse('…', 0), true)
      assert.equal(cleanProse('hello world', 5), 'hell…')
    } finally {
      Array.from = origFrom
    }
  })

  it('ratesOf traverses days in a single pass and queueInSight matches partition semantics', () => {
    const rawDays: MetricsDay[] = Array.from({ length: 30 }, (_, i) => ({
      day: `2026-11-${String(i + 1).padStart(2, '0')}`,
      started: 4,
      finished: 4,
      mergedByItself: 2,
      mergedByYou: 1,
      declined: 1,
      reviewsSafe: 3,
      reviewsRisky: 1,
      reviewsFailed: 0,
      proofsHold: 2,
      proofsBroken: 0,
      firstPass: 2,
      sentBack: 1,
      regressed: 0,
      tokens: 1000,
      cachedTokens: 0,
      reasoningTokens: 0,
      questions: 0,
      stops: 0,
    }))
    let indexReads = 0
    const proxied = new Proxy(rawDays, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) indexReads += 1
        return Reflect.get(target, prop, receiver)
      },
    })
    const rates = ratesOf(proxied)
    assert.equal(rates.merged, 90)
    assert.equal(rates.byItselfShare, 60 / 90)
    assert.equal(rates.riskyShare, 30 / 120)
    assert.equal(indexReads, 30, `expected single traversal (30 reads), got ${indexReads}`)

    const rows = [
      { slug: 'a', grade: 'P1', waiting: null, skipped: false },
      { slug: 'b', grade: 'P2', waiting: 'ci', skipped: false },
      { slug: 'c', grade: 'P1', waiting: null, skipped: true },
      { slug: 'd', grade: 'P0', waiting: null, skipped: false },
      { slug: 'e', grade: 'P0', waiting: null, skipped: false },
    ] as unknown as Parameters<typeof queueInSight>[0]
    const shut = queueInSight(rows, false, 2)
    assert.deepEqual(shut.rows.map((r) => r.slug), ['a', 'd', 'e'])
    assert.equal(shut.hidden, 2)
  })

  it('EpochCipher + parseWireObject avoid per-key JSON.parse on unescaped keys while rejecting escaped duplicates', () => {
    const keys = {
      transcriptHash: Buffer.alloc(32, 1),
      c2hKey: Buffer.alloc(32, 2),
      h2cKey: Buffer.alloc(32, 3),
      c2hNoncePrefix: Buffer.alloc(4, 4),
      h2cNoncePrefix: Buffer.alloc(4, 5),
    }
    const ids = {
      hostDeviceId: '11111111-1111-4111-8111-111111111111',
      clientDeviceId: '22222222-2222-4222-8222-222222222222',
      sessionId: '33333333-3333-4333-8333-333333333333',
      epoch: 1,
    }
    const host = new EpochCipher({ ...ids, role: 'host', keys })
    const client = new EpochCipher({ ...ids, role: 'client', keys })
    const wire = client.sealControl({ type: 'chat_send', message_id: '44444444-4444-4444-8444-444444444444', text: 'hello' })
    // Relay rewrites header peerDeviceId (bytes 2..18) from destination (host) to sender (client).
    const inbound = Buffer.from(wire)
    Buffer.from(ids.clientDeviceId.replaceAll('-', ''), 'hex').copy(inbound, 2)
    const opened = host.open(inbound)
    assert.equal(opened.peerDeviceId, ids.clientDeviceId)
    assert.equal(opened.sessionId, ids.sessionId)
    assert.equal(opened.seq, 1n)

    const origParse = JSON.parse
    let parseCalls = 0
    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
      parseCalls += 1
      return origParse(...args)
    }) as typeof JSON.parse
    try {
      const obj = parseWireObject(Buffer.from('{"a":1,"b":2,"c":{"d":3,"e":4}}'))
      assert.equal(obj.a, 1)
      // Only 1 JSON.parse call for the whole object, 0 for its 5 unescaped keys.
      assert.equal(parseCalls, 1)
      // Escaped duplicate key is still rejected!
      assert.throws(() => parseWireObject(Buffer.from('{"a":1,"\\u0061":2}')), /Invalid remote JSON/)
    } finally {
      JSON.parse = origParse
    }
  })

  it('review helpers (alignRows, detached, uncoveredChanges, ids, placement, validateReview, stress, description, pullStacks) preserve behavior and cut work', async () => {
    // alignRows fast paths + cachedAlignRows
    const added = alignRows('', 'a\nb\n')
    assert.deepEqual(added.map((r) => [r.kind, r.newLine, r.newText]), [['insert', 1, 'a'], ['insert', 2, 'b']])
    const deleted = alignRows('a\r\nb', '')
    assert.deepEqual(deleted.map((r) => [r.kind, r.oldLine, r.oldText]), [['delete', 1, 'a'], ['delete', 2, 'b']])
    const equal = alignRows('x\ny', 'x\ny')
    assert.equal(equal.every((r) => r.kind === 'equal'), true)
    const keyObj = { base: 'a\nb', head: 'a\nc' }
    const rows1 = cachedAlignRows(keyObj, keyObj.base, keyObj.head)
    const rows2 = cachedAlignRows(keyObj, keyObj.base, keyObj.head)
    assert.equal(rows1, rows2)

    // detached caches file reads per (fileId, side)
    let readCalls = 0
    const notes: Note[] = Array.from({ length: 10 }, (_, i) => ({
      id: `n${i}`,
      step: 's1',
      intent: 'comment',
      author: 'user',
      at: i,
      text: `note ${i}`,
      target: { kind: 'lines', fileId: 'a.ts', side: 'added', startLine: 1, endLine: 1, hash: '00000000' },
    }))
    const det = detached(notes, () => {
      readCalls += 1
      return 'line 1\nline 2\n'
    })
    assert.equal(det.length, 10)
    assert.equal(readCalls, 1)
    assert.equal(countNotes(notes).lines[0]?.count, 10)

    // uncoveredChanges interval subtraction
    const gaps = uncoveredChanges(
      [{ fileId: 'f', side: 'added', startLine: 1, endLine: 50_000 }],
      [
        { fileId: 'f', side: 'added', startLine: 10, endLine: 20 },
        { fileId: 'f', side: 'added', startLine: 15, endLine: 49_990 },
      ],
    )
    assert.deepEqual(gaps, [
      { fileId: 'f', side: 'added', startLine: 1, endLine: 9 },
      { fileId: 'f', side: 'added', startLine: 49_991, endLine: 50_000 },
    ])

    // targetOfReviewId + codeHostOf
    learnCodeHosts([{ name: 'corp', web: 'https://git.corp.example/' }])
    assert.equal(codeHostOf('corp')?.web, 'https://git.corp.example')
    assert.deepEqual(targetOfReviewId('https://git.corp.example/Org/Repo/pull/42?w=1'), {
      kind: 'pull',
      host: 'corp',
      owner: 'org',
      repo: 'repo',
      number: 42,
    })

    // Full stress review validates cleanly under sweep-line overlap check
    const stress = await buildStress()
    assert.deepEqual(validateReview(stress.review), [])
    const reviewWithOverlap: Review = {
      ...stress.review,
      nodes: stress.review.nodes.map((n, i) => (i <= 1 ? { ...n, position: { x: 0, y: 0 } } : n)),
    }
    assert.ok(validateReview(reviewWithOverlap).some((p) => p.includes('overlap')))

    // placement planPlacement + placeComments parity
    const commentable = new Map<string, ShownLines>([['a.ts', { RIGHT: new Set([1]), LEFT: new Set(), added: new Set([1]), removed: new Set() }]])
    const plan = planPlacement(stress.review, notes, commentable)
    assert.deepEqual(toPlace(stress.review, notes, commentable), plan.pending)
    assert.deepEqual(
      placeComments({ review: stress.review, notes, commentable, rules: plan.rules }),
      placeComments({ review: stress.review, notes, commentable }),
    )
    assert.ok(partLines(stress.review).size > 0)
    assert.ok(whereInWords(stress.review, notes[0]!).length > 0)

    // descriptionImages fast exit and code exclusion
    assert.deepEqual(descriptionImages('plain text with no images'), [])
    assert.deepEqual(descriptionImages('`![](https://a.test/1.png)` ![ok](https://a.test/2.png)'), ['https://a.test/2.png'])

    // pullStacks linear memoized walk on deep stack + cycle
    const deep = Array.from({ length: 100 }, (_, i) => ({
      url: `https://github.com/o/r/pull/${i + 1}`,
      repo: 'o/r',
      number: i + 1,
      title: `PR ${i + 1}`,
      author: 'a',
      state: 'open' as const,
      draft: false,
      head: `sha${i + 1}`,
      headBranch: `b${i + 1}`,
      baseBranch: i === 0 ? 'main' : `b${i}`,
      updatedAt: '2026-12-18T00:00:00Z',
    })) as unknown as Parameters<typeof pullStacks>[0]
    const places = pullStacks(deep)
    assert.equal(places.size, 100)
    assert.equal(places.get('https://github.com/o/r/pull/100')?.layer, 100)
  })

  it('autoresearch dashboard/log/rows, partCss, redact, tiers, and ui-drive match exact semantics', () => {
    const logLines = [
      JSON.stringify({ type: 'config', name: 'bench', metricName: 'ms', metricUnit: 'ms', bestDirection: 'lower' }),
      ...Array.from({ length: 50 }, (_, i) =>
        JSON.stringify({ run: i + 1, commit: `c${i}`, metric: 100 - i, metrics: { mem_mb: 50 + i, cpu_s: 1 + i }, status: 'keep', description: `try ${i}` }),
      ),
    ].join('\n')
    const log = parseLog(logLines)
    assert.equal(log.secondary.length, 2)
    const full = dashboardOf(log, { rows: 6 })
    const capped = dashboardOf(log, { rows: 6, maxSecondaryColumns: 1 })
    assert.deepEqual(full.summary, capped.summary)
    assert.equal(capped.table.columns.length, full.table.columns.length - 1)

    const bigOutput = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join('\n')
    const row = experimentRow('run_experiment', { command: 'bench' }, undefined, { output: bigOutput, running: true, opened: false })
    assert.equal(row.opens, true)
    assert.equal(row.lines.length, 6) // Running header + 5 preview lines

    const cssResult = partCss('\n\nbutton.primary {\n  color: #ffffff;\n}\nstray text', DARK_PALETTE)
    assert.ok(cssResult.problems.some((p) => p.includes('Line 5')))

    assert.deepEqual(referencedNames({ command: 'echo', args: ['$FOO', '${BAR}', '$$LIT', '${BAD-NAME}'] }), ['FOO', 'BAR'])
    assert.equal(scrubText('token=mysecretvalue123', ['mysecretvalue123']), 'token=[hidden]')
    assert.deepEqual(writtenSecrets({ url: 'https://user:supersecret@api.example.com/?api_key=anothersecret' }), ['supersecret', 'anothersecret'])
    assert.equal((redactEntry({ url: 'https://user:supersecret@api.example.com/?api_key=anothersecret' }) as { url: string }).url, 'https://user:[hidden]@api.example.com/?api_key=[hidden]')

    assert.equal(clampEffort({ efforts: ['low', 'high'] }, 'medium'), 'low')
    assert.equal(clampEffort({ efforts: [] }, 'high'), 'high')

    assert.equal(
      isUiDriveView({
        screen: 'home',
        revision: 1,
        visible: true,
        focus: null,
        overlay: null,
        selection: null,
        controls: [{ ref: 'btn1', role: 'button', label: 'Save', disabled: false, gestures: ['click'] }],
      }),
      true,
    )
    assert.equal(isUiDriveView({ screen: 'home', revision: 1, visible: true, focus: null, overlay: null, selection: null, bogus: 1 }), false)
  })
})
