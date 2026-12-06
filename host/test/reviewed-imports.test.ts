import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { linkReviewedImports } from '../src/reviewed-imports.ts'

// A reviewed integration's module graph is linked with @babel/parser, so each rule here must hold whatever its version.
function folder(t: TestContext, files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-reviewed-imports-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, code] of Object.entries(files)) writeFileSync(join(dir, name), code)
  return dir
}
const linked = (dir: string, name: string) => JSON.stringify(pathToFileURL(join(dir, name)).href)

test('every value import of a reviewed module is linked to its file, and type-only ones and built-ins are left as written', (t) => {
  const dir = folder(t, {
    'host.ts': [
      "import { a } from './a.ts'",
      "import type { T } from './types.ts'",
      "export * from './b.ts'",
      "export { c } from './c.ts'",
      "export type { U } from './types.ts'",
      "import { readFileSync } from 'node:fs'",
      "export default async () => (await import('./d.ts')).d + a",
    ].join('\n'),
    'a.ts': 'export const a = 1',
    'b.ts': 'export const b = 2',
    'c.ts': 'export const c = 3',
    'd.ts': 'export const d = 4',
    'types.ts': 'export type T = number\nexport type U = string',
  })
  linkReviewedImports(dir)
  const host = readFileSync(join(dir, 'host.ts'), 'utf8')
  for (const name of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) assert.ok(host.includes(linked(dir, name)), `${name} is linked`)
  assert.ok(host.includes("import type { T } from './types.ts'"), 'a type-only import stays as written')
  assert.ok(host.includes("export type { U } from './types.ts'"), 'a type-only export stays as written')
  assert.ok(host.includes("from 'node:fs'"), 'a built-in module stays as written')
})

test('a reviewed TSX module parses, and its imports are linked', (t) => {
  const dir = folder(t, {
    'host.ts': "export { view } from './view.tsx'",
    'view.tsx': "import { label } from './label.ts'\nexport const view = () => <p title={label}>{label}</p>",
    'label.ts': "export const label = 'hi'",
  })
  linkReviewedImports(dir)
  assert.ok(readFileSync(join(dir, 'view.tsx'), 'utf8').includes(linked(dir, 'label.ts')))
})

test('require, import = require and an import of a computed path are refused', (t) => {
  for (const code of ["const fs = require('fs')", "import fs = require('fs')", "const name = './a.ts'\nexport default () => import(name)"]) {
    const dir = folder(t, { 'host.ts': code, 'a.ts': 'export const a = 1' })
    assert.throws(() => linkReviewedImports(dir), /ESM imports|literal import paths/, code)
  }
})
