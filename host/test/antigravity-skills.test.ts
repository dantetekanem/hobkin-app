import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { antigravitySkillsSection } from '../src/antigravity/skills.ts'

function writeSkill(dir: string, content: string): string {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'SKILL.md')
  writeFileSync(file, content, 'utf8')
  return file
}

test('antigravitySkillsSection inherits Hobkin + enabled Pi skills, follows symlinks, and respects exclusions', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'hobkin-agy-skills-'))
  try {
    const home = join(sandbox, 'home')
    const root = join(sandbox, 'hobkin-home')
    const agentDir = join(sandbox, 'pi-agent')
    const external = join(sandbox, 'external-skills')

    // Native agy skill under ~/.agents/skills (must NOT be duplicated).
    const nativeHerdr = writeSkill(join(home, '.agents', 'skills', 'herdr'), '---\nname: herdr\ndescription: Terminal mux\n---\n')

    // Shipped Hobkin skill.
    const shippedCopy = writeSkill(join(sandbox, 'shipped', 'copywriting'), '---\nname: copywriting\ndescription: Clear copy\n---\n')

    // Hobkin picked skill (symlinked into <root>/skills/).
    const haDir = join(external, 'home-assistant')
    writeSkill(haDir, '---\nname: home-assistant-manager\ndescription: >\n  Manage Home Assistant\n  automations safely.\n---\n')
    mkdirSync(join(root, 'skills'), { recursive: true })
    symlinkSync(haDir, join(root, 'skills', 'home-assistant-manager'))

    // Pi personal skills: direct, symlinked, nested synced/, disabled, disable-model-invocation, external hobkin, duplicate herdr.
    writeSkill(join(agentDir, 'skills', 'write-swift'), '---\nname: write-swift\ndescription: Modern Swift guidelines\n---\n')
    const railsDir = join(external, 'rails-engineer')
    writeSkill(railsDir, '---\nname: rails-engineer\ndescription: "Build Rails apps cleanly"\n---\n')
    symlinkSync(railsDir, join(agentDir, 'skills', 'rails-engineer'))
    symlinkSync(join(home, '.agents', 'skills', 'herdr'), join(agentDir, 'skills', 'herdr'))
    writeSkill(join(agentDir, 'skills', 'hobkin'), '---\nname: hobkin\ndescription: External hobkin CLI\n---\n')
    writeSkill(
      join(agentDir, 'skills', 'manual-only'),
      '---\nname: manual-only\ndescription: Manual skill\ndisable-model-invocation: true\n---\n',
    )
    writeSkill(join(agentDir, 'skills', 'synced', 'abc', 'pdf'), '---\nname: pdf\ndescription: Work with PDFs\n---\n')
    writeSkill(join(agentDir, 'skills', 'synced', 'abc', 'disabled-one'), '---\nname: disabled-one\ndescription: Disabled in settings\n---\n')
    writeFileSync(
      join(agentDir, 'settings.json'),
      JSON.stringify({ skills: ['-skills/synced/abc/disabled-one/SKILL.md'] }),
      'utf8',
    )

    const section = antigravitySkillsSection({ root, agentDir, home, shipped: [shippedCopy] })
    assert.ok(section.startsWith('## Hobkin & Pi Skills'))
    assert.match(section, /- copywriting \(.*copywriting\/SKILL\.md\): Clear copy/)
    assert.match(section, /- home-assistant-manager \(.*\): Manage Home Assistant automations safely\./)
    assert.match(section, /- pdf \(.*synced\/abc\/pdf\/SKILL\.md\): Work with PDFs/)
    // The folder most skills are in is said once.
    assert.ok(section.includes(`A skill with no path beside its name is \`${join(agentDir, 'skills', '<name>', 'SKILL.md')}\``))
    assert.match(section, /^- rails-engineer: Build Rails apps cleanly$/m)
    assert.match(section, /^- write-swift: Modern Swift guidelines$/m)

    // Excluded / native-deduplicated skills must not appear.
    assert.doesNotMatch(section, /\bherdr\b/)
    assert.doesNotMatch(section, /\bhobkin \(/)
    assert.doesNotMatch(section, /\bmanual-only\b/)
    assert.doesNotMatch(section, /\bdisabled-one\b/)
    assert.ok(nativeHerdr)

    // Byte budget cap truncates cleanly at line boundaries.
    const budget = Buffer.byteLength(section, 'utf8') - 30
    const tiny = antigravitySkillsSection({ root, agentDir, home, shipped: [shippedCopy], maxBytes: budget })
    assert.ok(Buffer.byteLength(tiny, 'utf8') <= budget)
    assert.ok(tiny.includes('copywriting'))
    assert.ok(!tiny.includes('write-swift'))
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
})
