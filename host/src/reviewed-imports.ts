import { parse } from '@babel/parser'
import { traverseFast, type Expression, type StringLiteral } from '@babel/types'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { extname, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { REPOSITORY_ROOT } from './home.ts'

/** Link the reviewed ESM graph before running its manifest. The original folder is never modified or loaded. */
export function linkReviewedImports(copy: string): void {
  const root = realpathSync(copy)
  const pending = ['integration.ts', 'host.ts'].map(name => join(root, name)).filter(existsSync)
  const seen = new Set<string>()
  const packageExists = new Map<string, boolean>()
  const hasPackage = (pkg: string): boolean => {
    let found = packageExists.get(pkg)
    if (found === undefined) {
      found = existsSync(join(REPOSITORY_ROOT, 'node_modules', pkg))
      packageExists.set(pkg, found)
    }
    return found
  }
  while (pending.length) {
    const file = pending.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    const ext = extname(file)
    if (ext === '.json') continue
    if (!['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs'].includes(ext)) throw Error(`Unsupported reviewed module: ${ext}`)
    const code = readFileSync(file, 'utf8')
    const tree = parse(code, { sourceType: 'module', createImportExpressions: true, plugins: ['typescript', ...(ext.endsWith('x') ? ['jsx' as const] : [])] })
    const links: { start: number; end: number; url: string }[] = []
    function link(source: Expression | StringLiteral) {
      if (source.type !== 'StringLiteral') throw Error('Reviewed modules need literal import paths.')
      const name = source.value
      if (isBuiltin(name)) return
      let url: string | undefined
      if (name.startsWith('./') || name.startsWith('../')) {
        const resolved = realpathSync(fileURLToPath(import.meta.resolve(name, pathToFileURL(file).href)))
        if (resolved.startsWith(root + sep)) {
          pending.push(resolved)
          url = pathToFileURL(resolved).href
        }
      } else if (!name.split('/').some(part => part === '.' || part === '..')) {
        const pkg = name.match(/^((?:@[\w.-]+\/)?[\w-][\w.-]*)(?:\/|$)/)?.[1]
        if (name.startsWith('#shared/') || name.startsWith('#host/') || (pkg && hasPackage(pkg))) {
          url = import.meta.resolve(name)
        }
      }
      if (!url) throw Error(`Unsupported import from a reviewed folder: ${name}`)
      links.push({ start: source.start!, end: source.end!, url })
    }
    traverseFast(tree, node => {
      if (node.type === 'ImportDeclaration' && node.importKind !== 'type') link(node.source)
      if (node.type === 'ExportAllDeclaration' && node.exportKind !== 'type') link(node.source)
      if (node.type === 'ExportNamedDeclaration' && node.exportKind !== 'type' && node.source) link(node.source)
      if (node.type === 'ImportExpression') link(node.source)
      if (node.type === 'TSImportEqualsDeclaration' || (node.type === 'Identifier' && node.name === 'require')) throw Error('Reviewed host modules must use ESM imports.')
    })
    if (!links.length) continue
    let end = 0
    const chunks: string[] = []
    for (const link of links.sort((a, b) => a.start - b.start)) {
      chunks.push(code.slice(end, link.start), JSON.stringify(link.url))
      end = link.end
    }
    const rewritten = chunks.join('') + code.slice(end)
    if (rewritten !== code) writeFileSync(file, rewritten)
  }
}
