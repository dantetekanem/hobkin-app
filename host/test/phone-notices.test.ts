import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Notice, NoticePhone } from '#shared/remote/notices.ts'
import type { PushAnswer } from '../src/remote/apple-push.ts'
import { PhoneNotices } from '../src/remote/notices.ts'
import { temporaryDirectory } from './support.ts'

const MINUTE = 60_000, HOUR = 60 * MINUTE
const phone: NoticePhone = { token: 'ab'.repeat(32), environment: 'sandbox', key: '0f'.repeat(32) }
/** Until everything under way in this process has run. */
const quiet = () => new Promise((resolve) => setImmediate(resolve))

const deploy = { id: 'a1b2c3d4', title: 'Deploy the site' }

/** A Mac with a clock a test turns, a user who touches it or not, and a stand-in for Apple. */
function mac(t: TestContext, { root = temporaryDirectory(t), start = 1_800_000_000_000 } = {}) {
  const at = { now: start, touched: start, locked: false, looks: 0, phone: phone as NoticePhone | null | undefined, answers: [] as PushAnswer['outcome'][], apple: Promise.resolve(), asked: 0 }
  const sent: Notice[] = [], seen = new Map<string, number>()
  let timer: { at: number; work: () => void } | null = null
  const notices = new PhoneNotices({
    file: () => join(root, 'client', 'phone-notices.json'),
    now: () => at.now,
    setTimer: (work, ms) => {
      const mine = (timer = { at: at.now + ms, work })
      return () => { if (timer === mine) timer = null }
    },
    use: async () => (at.looks++, { isUnlocked: !at.locked, idleMs: at.now - at.touched }),
    phone: () => at.phone,
    seenSince: (agent) => seen.get(agent) ?? null,
    send: async (_phone, notice) => {
      at.asked++
      await at.apple
      const outcome = at.answers.shift() ?? 'taken'
      if (outcome === 'taken') sent.push(notice)
      return { outcome, reason: outcome }
    },
    gone: async () => void (at.phone = null),
  })
  /** Lets time pass, with every look that falls in it. */
  const pass = async (ms: number, { touching = false } = {}) => {
    const until = at.now + ms
    for (;;) {
      const next = timer && timer.at <= until ? timer : null
      at.now = next?.at ?? until
      if (touching) at.touched = at.now
      if (!next) return
      timer = null
      next.work()
      await quiet()
    }
  }
  return { at, sent, seen, notices, pass, root, waits: () => timer !== null, words: () => sent.map(({ text }) => text) }
}

test('a message waits while the user is at the Mac, and goes when they leave', async (t) => {
  const { notices, sent, pass, words } = mac(t)
  assert.match(await notices.tell(deploy, 'The deploy failed.\nShall I roll back?'), /at the Mac/)
  await pass(HOUR, { touching: true })
  assert.deepEqual(words(), [])
  await pass(MINUTE)
  assert.deepEqual(words(), [])
  await pass(MINUTE + 1)
  assert.deepEqual(sent, [{ agent: deploy.id, title: deploy.title, text: 'The deploy failed. Shall I roll back?', at: 1_800_000_000_000 }])
  await pass(HOUR)
  assert.equal(sent.length, 1)
})

test('with nobody at the Mac, or its screen locked, a message goes at once', async (t) => {
  for (const leave of [{ touched: 0 }, { locked: true }]) {
    const { at, notices, words } = mac(t)
    Object.assign(at, leave)
    assert.match(await notices.tell(deploy, 'The deploy failed.'), /Apple has it/)
    assert.deepEqual(words(), ['The deploy failed.'])
  }
})

test('a message the user has read never goes', async (t) => {
  const { notices, pass, words } = mac(t)
  await notices.tell(deploy, 'The deploy failed.')
  notices.read('another')
  notices.read(deploy.id)
  await pass(HOUR)
  assert.deepEqual(words(), [])
})

test('a conversation on the screen counts as seen only once the Mac was touched after the turn ended', async (t) => {
  const left = mac(t)
  await left.notices.tell(deploy, 'The deploy failed.')
  // The answer came up in front of an empty chair.
  left.seen.set(deploy.id, left.at.now + 5_000)
  await left.pass(HOUR)
  assert.deepEqual(left.words(), ['The deploy failed.'])

  const stayed = mac(t)
  await stayed.notices.tell(deploy, 'The deploy failed.')
  stayed.seen.set(deploy.id, stayed.at.now + 5_000)
  await stayed.pass(10_000, { touching: true })
  stayed.at.locked = true
  await stayed.pass(HOUR)
  assert.deepEqual(stayed.words(), [], 'the lock was the last thing they touched')
})

test('a newer message takes the place of the one still held', async (t) => {
  const { at, notices, pass, words } = mac(t)
  await notices.tell(deploy, 'The deploy failed.')
  at.now += MINUTE
  at.touched = at.now
  await notices.tell(deploy, 'It failed twice. The site is down.')
  await notices.tell({ id: 'e5f6a7b8', title: 'Move the data' }, 'The disk is full.')
  await pass(HOUR)
  assert.deepEqual(words(), ['It failed twice. The site is down.', 'The disk is full.'])
})

test('an agent sends one message until it is read or an hour passed, and the Mac six an hour', async (t) => {
  const { at, notices, pass, words } = mac(t)
  at.locked = true
  await notices.tell(deploy, 'One.')
  await assert.rejects(notices.tell(deploy, 'Two.'), /has not looked/)
  notices.read(deploy.id)
  await notices.tell(deploy, 'Three.')
  await pass(HOUR)
  await notices.tell(deploy, 'Four.')
  assert.deepEqual(words(), ['One.', 'Three.', 'Four.'])

  for (let n = 0; n < 5; n++) await notices.tell({ id: `agent${n}`, title: 'Another' }, 'Help.')
  await assert.rejects(notices.tell({ id: 'late', title: 'Late' }, 'Help.'), /six messages/)
  at.locked = false
  at.touched = at.now
  await assert.rejects(notices.tell({ id: 'late', title: 'Late' }, 'Help.'), /six messages/)
  assert.equal(words().length, 8)
})

test('a message Apple cannot take now is kept, and goes later', async (t) => {
  const { at, notices, pass, words } = mac(t)
  at.locked = true
  at.answers = ['later', 'later', 'later']
  assert.match(await notices.tell(deploy, 'The deploy failed.'), /tries again/)
  await pass(30_000 + 60_000 + 119_000)
  assert.deepEqual(words(), [])
  await pass(1_000)
  assert.deepEqual(words(), ['The deploy failed.'])
})

test('a message read while Apple had not answered yet does not wait again', async (t) => {
  const { at, notices, pass, words } = mac(t)
  at.locked = true
  at.answers = ['later']
  let answer = () => {}
  at.apple = new Promise((resolve) => { answer = resolve })
  const told = notices.tell(deploy, 'The deploy failed.')
  await quiet()
  assert.equal(at.asked, 1)
  await assert.rejects(notices.tell(deploy, 'Again.'), /has not looked/)
  notices.read(deploy.id)
  answer()
  await told
  await pass(HOUR)
  assert.deepEqual([at.asked, words()], [1, []])
})

test('a phone Apple does not know any more is forgotten', async (t) => {
  const { at, notices, words } = mac(t)
  at.locked = true
  at.answers = ['gone']
  await assert.rejects(notices.tell(deploy, 'The deploy failed.'), /Nothing was sent/)
  assert.equal(at.phone, null)
  at.answers = ['refused']
  at.phone = phone
  await assert.rejects(notices.tell(deploy, 'The deploy failed.'), /Apple refused it \(refused\)/)
  assert.deepEqual(words(), [])
})

test('without a phone nothing is taken, and what was held is over', async (t) => {
  const { at, notices, pass, words } = mac(t)
  await notices.tell(deploy, 'The deploy failed.')
  at.phone = null
  await assert.rejects(notices.tell(deploy, 'Again.'), /Nothing was sent/)
  await pass(HOUR)
  at.phone = phone
  await pass(HOUR)
  assert.deepEqual(words(), [])
})

test('what is held outlives a restart of hobkin, and is over after twelve hours', async (t) => {
  const before = mac(t)
  await before.notices.tell(deploy, 'The deploy failed.')
  const after = mac(t, { root: before.root, start: before.at.now + HOUR })
  after.at.phone = undefined
  after.at.locked = true
  await after.notices.look()
  assert.deepEqual(after.words(), [], 'hobkin does not know yet whether Remote is on')
  after.at.phone = phone
  await after.notices.look()
  await quiet()
  assert.deepEqual(after.words(), ['The deploy failed.'])
  const again = mac(t, { root: before.root, start: after.at.now + 1 })
  await again.notices.look()
  assert.deepEqual(again.words(), [])
  await assert.rejects(again.notices.tell(deploy, 'Two.'), /has not looked/)

  const old = mac(t)
  await old.notices.tell(deploy, 'The deploy failed.')
  await old.pass(12 * HOUR + 1, { touching: true })
  await old.pass(HOUR)
  assert.deepEqual(old.words(), [])
})

test('nothing looks at the Mac while no message is held', async (t) => {
  const { at, notices, pass, root, waits } = mac(t)
  notices.read(deploy.id)
  await notices.look()
  await pass(HOUR)
  assert.equal(at.looks, 0)
  assert.equal(existsSync(join(root, 'client', 'phone-notices.json')), false)

  await notices.tell(deploy, 'The deploy failed.')
  await pass(HOUR, { touching: true })
  assert.ok(at.looks <= 32, `${at.looks} looks in an hour`)
  notices.read(deploy.id)
  await pass(HOUR)
  assert.equal(waits(), false)
  assert.deepEqual((JSON.parse(readFileSync(join(root, 'client', 'phone-notices.json'), 'utf8')) as { held: unknown[] }).held, [])
})

test('no secret and no local path leaves, and a message is short', async (t) => {
  const { at, notices, words } = mac(t)
  at.locked = true
  const secret = `sk-ant-${'a1B2'.repeat(12)}`
  await notices.tell(deploy, `It needs ${secret} in /Users/someone/.env`)
  assert.ok(!words()[0]!.includes(secret) && !words()[0]!.includes('someone'), words()[0])
  for (const wrong of ['', '   ', 'x'.repeat(301), 7]) await assert.rejects(notices.tell({ id: 'b', title: 'B' }, wrong as string), /300 characters/)
  await notices.tell({ id: 'c', title: 'C' }, `${'Now. '.repeat(59)}Now.`)
})
