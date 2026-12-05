import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AntigravityCommands, antigravityCommandsOf, formatAntigravityUsage } from '../src/antigravity/commands.ts'

test('antigravityCommandsOf filters TUI/native commands and always includes /usage and /compact', () => {
  const cmds = antigravityCommandsOf([
    { name: 'model', description: 'Switch model' },
    { name: 'effort', description: 'Switch effort' },
    { name: 'exit', description: 'Quit' },
    { name: 'plan', description: 'Plan before coding' },
    { name: '/boost', description: 'Deep thinking mode' },
  ])
  const names = cmds.map((c) => c.name)
  assert.ok(!names.includes('model'))
  assert.ok(!names.includes('effort'))
  assert.ok(!names.includes('exit'))
  assert.ok(names.includes('plan'))
  assert.ok(names.includes('boost'))
  assert.ok(names.includes('usage'))
  assert.ok(names.includes('compact'))
  assert.equal(cmds.find((c) => c.name === 'usage')?.way, 'shown')
  assert.equal(cmds.find((c) => c.name === 'compact')?.way, 'sent')
  assert.equal(cmds.find((c) => c.name === 'plan')?.way, 'sent')
})

test('formatAntigravityUsage renders quota groups as clean Markdown', () => {
  const md = formatAntigravityUsage([
    {
      name: 'Gemini',
      description: 'Pro & Flash',
      buckets: [{ id: 'b1', name: '5h', window: '5h', remainingFraction: 0.72, resetTime: null }],
    },
  ])
  assert.match(md, /### Gemini/)
  assert.match(md, /72% left \(28% used\)/)
  assert.match(formatAntigravityUsage([]), /No Antigravity usage/)
})

test('AntigravityCommands caches remembered ACP commands and answers /usage directly', async () => {
  const commands = new AntigravityCommands({
    findAgy: () => '/fake/agy',
    run: (_file, args, _opts, done) => {
      assert.deepEqual(args, ['usage', '--json'])
      done(
        null,
        JSON.stringify({
          status: 'SUCCESS',
          command: {
            data: {
              groups: [
                {
                  name: 'Google AI Ultra',
                  description: '',
                  buckets: [{ id: 'w1', name: 'Rolling', window: '5h', remaining_fraction: 0.91, reset_time: null }],
                },
              ],
            },
          },
        }),
        '',
      )
    },
  })

  commands.remember('/repo', [{ name: 'grill-me', description: 'Interview before coding' }])
  const listed = await commands.list('/repo')
  assert.ok(listed.some((c) => c.name === 'grill-me'))
  assert.ok(listed.some((c) => c.name === 'usage' && c.way === 'shown'))

  const shown = await commands.show('usage')
  assert.match(shown, /Google AI Ultra/)
  assert.match(shown, /91% left/)

  await assert.rejects(() => commands.show('compact'), /not answered directly/)
})
