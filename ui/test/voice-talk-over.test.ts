import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DUCKED_VOLUME, TalkOver } from '../src/features/voice/talk-over.ts'

/** Speech as a run of syllables, 40 ms a frame: loud, softer and never flat, with a short gap between words. */
function speech(level: number, seed = 1) {
  return (frame: number) => {
    const beat = (frame * 7 + seed * 13) % 11
    if (beat === 0) return level * 0.08
    return level * (0.45 + 0.55 * Math.abs(Math.sin(frame * 1.7 + seed)))
  }
}
const silence = () => 0

/**
 * One room: hobkin plays through the speakers, some of it comes back late, and a person may speak.
 * Turning hobkin down turns its echo down, after the same delay, and leaves the person alone.
 */
function room({ hobkin, person, echo, delay = 3, noise = 0.004, frames, from = 0, talkOver = new TalkOver<number>() }: {
  hobkin: (frame: number) => number; person: (frame: number) => number; echo: number | ((frame: number) => number)
  delay?: number; noise?: number; frames: number; from?: number; talkOver?: TalkOver<number>
}) {
  const heard = { ducks: 0, duckedFrames: 0, openedAt: -1, sent: [] as number[], talkOver }
  const volume: number[] = []
  let ducked = false
  for (let frame = from; frame < from + frames; frame++) {
    volume[frame] = ducked ? DUCKED_VOLUME : 1
    if (ducked) heard.duckedFrames += 1
    const then = frame - delay
    const share = typeof echo === 'number' ? echo : echo(frame)
    const back = then >= from ? hobkin(then) * volume[then]! * share : 0
    const mic = Math.hypot(back, person(frame), noise)
    const output = Math.max(...[0, 1, 2, 3, 4, 5].map((ago) => frame - ago >= from ? hobkin(frame - ago) : 0))
    const step = talkOver.hear(frame, mic, output)
    if (step.act === 'duck') { ducked = true; heard.ducks += 1 }
    if (step.act === 'restore') ducked = false
    if (step.act === 'open') return { ...heard, openedAt: frame, sent: step.send }
  }
  return heard
}

test('hobkin never stops for its own echo, whether the room returns a little or most of it', () => {
  for (const echo of [0, 0.05, 0.15, 0.3, 0.5, 0.8]) {
    for (const delay of [1, 3, 5]) {
      for (const level of [0.08, 0.2, 0.4]) {
        const alone = room({ hobkin: speech(level), person: silence, echo, delay, frames: 1500 })
        assert.equal(alone.openedAt, -1, `echo ${echo}, ${delay * 40} ms late, at ${level}`)
        assert.ok(alone.ducks <= 6, `hobkin turned itself down ${alone.ducks} times in a minute (echo ${echo}, delay ${delay}, level ${level})`)
      }
    }
  }
})

test('a voice twice as loud as the echo stops hobkin within half a second, and its first word goes out', () => {
  for (const echo of [0, 0.05, 0.15, 0.3]) {
    for (const voice of [0.05, 0.1, 0.2]) {
      if (voice < 0.2 * echo * 2) continue
      const { talkOver } = room({ hobkin: speech(0.2), person: silence, echo, frames: 100 })
      const said = speech(voice, 4)
      const began = 130
      const over = room({ hobkin: speech(0.2), person: (frame) => frame >= began ? said(frame) : 0, echo, from: 100, frames: 200, talkOver })
      assert.ok(over.openedAt >= began, `echo ${echo}, voice ${voice} was never heard`)
      assert.ok(over.openedAt - began <= 13, `echo ${echo}, voice ${voice} took ${(over.openedAt - began) * 40} ms`)
      assert.ok(over.sent[0]! <= began, `echo ${echo}, voice ${voice} lost ${over.sent[0]! - began} frames of its first word`)
      assert.deepEqual(over.sent, Array.from({ length: over.sent.length }, (_, i) => over.sent[0]! + i), 'in order, with no gap')
    }
  }
})

test('a short loud word is enough, and one knock is not', () => {
  const { talkOver } = room({ hobkin: speech(0.2), person: silence, echo: 0.05, frames: 60 })
  const word = room({ hobkin: speech(0.2), person: (frame) => frame >= 70 && frame < 78 ? 0.12 : 0, echo: 0.05, from: 60, frames: 60, talkOver })
  assert.ok(word.openedAt >= 70 && word.openedAt <= 78)

  const knock = room({ hobkin: speech(0.2), person: (frame) => frame % 40 === 0 ? 0.4 : 0, echo: 0.05, from: 200, frames: 400, talkOver })
  assert.equal(knock.openedAt, -1)
})

test('a room that starts to echo more, such as after the volume goes up, still does not stop hobkin', () => {
  const louder = room({ hobkin: speech(0.2), person: silence, echo: (frame) => frame < 200 ? 0.04 : 0.45, frames: 1200 })
  assert.equal(louder.openedAt, -1)
  assert.ok(louder.ducks <= 6, `${louder.ducks} ducks`)
})

test('when hobkin finishes first, the word already begun is kept and an echo is not', () => {
  const talkOver = new TalkOver<string>()
  for (let i = 0; i < 40; i++) assert.equal(talkOver.hear('echo', 0.008, 0.2).act, 'hold')
  assert.equal(talkOver.hear('quiet', 0.004, 0.1, false).act, 'hold')
  talkOver.hear('first sound', 0.09, 0, false)
  assert.ok(talkOver.end().includes('first sound'))

  for (let i = 0; i < 10; i++) talkOver.hear('echo', 0.008, 0.2)
  assert.deepEqual(talkOver.end(), [])

  assert.equal(talkOver.hear('one', 0.09, 0, false).act, 'hold')
  const step = talkOver.hear('two', 0.09, 0, false)
  assert.deepEqual([step.act, step.send], ['open', ['one', 'two']])
})
