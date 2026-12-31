import { afterAll } from 'bun:test'
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Work may check out the suite under a hidden directory, which is not a research project. */
export function projectFixture(sample?: string): string {
  const raw = mkdtempSync(join(tmpdir(), 'conference-project-'))
  try {
    const project = realpathSync(raw)
    if (sample) copyFileSync(join(import.meta.dirname, sample), join(project, sample))
    afterAll(() => rmSync(project, { recursive: true, force: true }))
    return project
  } catch (error) {
    rmSync(raw, { recursive: true, force: true })
    throw error
  }
}
