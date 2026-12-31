/**
 * Rust / Cargo support for change-review: toolchain discovery, clean Cargo environment, integration test target
 * mapping, balanced Rust function extraction, panic probe insertion, and syntax-only parse checking via rustfmt.
 */
import { accessSync, constants, existsSync, lstatSync, readFileSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { runProgram } from './git.ts'

export type CargoTestTarget =
  | {
      kind: 'integration'
      /** Workspace package name when the test lives inside a member crate; omitted for the root package. */
      package?: string
      /** Cargo integration test target name (`--test <target>`). */
      target: string
    }
  | {
      kind: 'lib'
      /** Workspace package name when the test lives inside a member crate; omitted for the root package. */
      package?: string
      /** Module path filter passed to `cargo test --lib <filter>` (for example `remote::relay::subscriptions_test::`). */
      filter: string
    }

export interface RustFunction {
  /** Qualified symbol name (`Type::method`, `module::func`, or `func`). */
  symbol: string
  /** Bare function identifier. */
  name: string
  /** 1-indexed inclusive line range of the function item (signature through closing brace). */
  startLine: number
  endLine: number
  /** Character offsets of the function body's opening `{` and closing `}` in the source text. */
  bodyOpen: number
  bodyClose: number
}

const VALID_IDENT = /^[A-Za-z0-9_-]+$/
const VALID_PKG = /^[A-Za-z0-9_.-]+$/
const VALID_EDITION = /^(2015|2018|2021|2024)$/

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function findToolchainBinary(name: string, envPath = process.env.PATH, home = homedir()): string | undefined {
  const folders = [
    ...(envPath ?? '').split(delimiter).filter(isAbsolute),
    join(home, '.cargo', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  const seen = new Set<string>()
  for (const folder of folders) {
    if (seen.has(folder)) continue
    seen.add(folder)
    const candidate = join(folder, name)
    if (isExecutableFile(candidate)) return candidate
  }
  return undefined
}

/** Finds an installed `cargo` executable on PATH or `~/.cargo/bin`. Never resolves inside a reviewed checkout. */
export const cargoProgram = (envPath = process.env.PATH, home = homedir()): string | undefined => findToolchainBinary('cargo', envPath, home)

/** Finds an installed `rustfmt` executable on PATH or `~/.cargo/bin`. Never resolves inside a reviewed checkout. */
export const rustfmtProgram = (envPath = process.env.PATH, home = homedir()): string | undefined => findToolchainBinary('rustfmt', envPath, home)

/**
 * Strips parent Cargo/Tauri build variables (`CARGO_TARGET_*_RUNNER`, `CARGO_MANIFEST_DIR`, `CARGO_PKG_*`, `OUT_DIR`,
 * `RUSTUP_TOOLCHAIN*`, `RUST_RECURSION_COUNT`, `RUSTFLAGS`) while keeping `CARGO_HOME`, `RUSTUP_HOME`, and any
 * caller-supplied `CARGO_TARGET_DIR`, and ensures the Cargo bin directory sits on `PATH`.
 */
export function cleanCargoEnv(inherited: NodeJS.ProcessEnv, cargoBin?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(inherited)) {
    if (value === undefined) continue
    if (key.startsWith('CARGO_') && key !== 'CARGO_HOME' && key !== 'CARGO_TARGET_DIR') continue
    if (key === 'OUT_DIR' || key === 'RUST_RECURSION_COUNT' || key === 'RUSTFLAGS' || key.startsWith('RUSTUP_TOOLCHAIN')) continue
    env[key] = value
  }
  if (cargoBin) {
    const binDir = dirname(cargoBin)
    const parts = (env.PATH ?? '').split(delimiter).filter(Boolean)
    if (!parts.includes(binDir)) env.PATH = [binDir, ...parts].join(delimiter)
    // Under an isolated temp HOME (such as suite checks), a rustup proxy at `<owner>/.cargo/bin/<tool>`
    // would otherwise attempt to download a fresh toolchain into the empty temp HOME unless CARGO_HOME
    // and RUSTUP_HOME point to the installed toolchain beside that binary.
    if (basename(binDir) === 'bin') {
      const cargoRoot = dirname(binDir)
      if (basename(cargoRoot) === '.cargo') {
        if (!env.CARGO_HOME) env.CARGO_HOME = cargoRoot
        const rustupRoot = join(dirname(cargoRoot), '.rustup')
        if (!env.RUSTUP_HOME && existsSync(rustupRoot)) env.RUSTUP_HOME = rustupRoot
      }
    }
  }
  env.CARGO_TERM_COLOR = 'never'
  env.CARGO_TERM_PROGRESS_WHEN = 'never'
  return env
}

/** Syntactic check for Cargo integration test paths (`tests/<name>.rs` or `<crate>/tests/<name>.rs`, never under `src/`). */
export const isRustIntegrationTestPath = (path: string): boolean => !/(^|\/)src\//.test(path) && /^(?:[\w.-]+\/)*tests\/[^/]+\.rs$/.test(path)

/** Syntactic check for Rust crate unit-test files (`src/.../*_test.rs`, `src/.../*_tests.rs`, `src/.../tests.rs`). */
export const isRustUnitTestPath = (path: string): boolean => /^(?:[\w.-]+\/)*src\/(?:.+\/)?(?:[^/]+_tests?\.rs|tests\.rs)$/.test(path)

/** Syntactic check for any Rust test file runnable by Cargo (integration test or crate unit-test file). */
export const isRustTestPath = (path: string): boolean => isRustIntegrationTestPath(path) || isRustUnitTestPath(path)

const VALID_MOD_SEG = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Extracts the first Cargo/rustc compiler error line from failed build output, or null if none is present. */
export function cargoCompileError(output: string): string | null {
  const specific = output.match(/^\s*error\[E\d{4}\]:[^\n]+/m)
  if (specific) return specific[0].trim().slice(0, 240)
  const compile = output.match(/^\s*error: could not compile [^\n]+/m)
  if (compile) return compile[0].trim().slice(0, 240)
  return null
}

function readManifestSection(toml: string, section: string): string {
  const header = new RegExp(`^\\[${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]\\s*(?:#.*)?$`, 'm')
  const match = header.exec(toml)
  if (!match) return ''
  const after = toml.slice(match.index + match[0].length)
  const next = /^\s*\[/m.exec(after)
  return next ? after.slice(0, next.index) : after
}

function manifestPackageInfo(manifestPath: string): { name: string | null; autotests: boolean; hasLib: boolean; explicitTests: Map<string, string> } | null {
  try {
    if (!lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile()) return null
    const text = readFileSync(manifestPath, 'utf8')
    const pkg = readManifestSection(text, 'package')
    const nameMatch = /^\s*name\s*=\s*"([^"\n]+)"/m.exec(pkg)
    const name = nameMatch && VALID_PKG.test(nameMatch[1]!) ? nameMatch[1]! : null
    const autoMatch = /^\s*autotests\s*=\s*(true|false)\b/m.exec(pkg)
    const autotests = autoMatch ? autoMatch[1] === 'true' : true
    const hasLib = /^\s*\[lib\]\s*(?:#.*)?$/m.test(text)
    const explicitTests = new Map<string, string>()
    for (const block of text.split(/^\s*\[\[test\]\]\s*(?:#.*)?$/m).slice(1)) {
      const nextSection = /^\s*\[/m.exec(block)
      const body = nextSection ? block.slice(0, nextSection.index) : block
      const tName = /^\s*name\s*=\s*"([^"\n]+)"/m.exec(body)?.[1]
      const tPath = /^\s*path\s*=\s*"([^"\n]+)"/m.exec(body)?.[1]
      if (tName && tPath && VALID_IDENT.test(tName)) explicitTests.set(tPath.replace(/^\.\//, ''), tName)
    }
    return { name, autotests, hasLib, explicitTests }
  } catch {
    return null
  }
}

/**
 * Resolves a repo-relative Rust test file to the Cargo invocation target needed to run it:
 * - Integration test (`tests/<name>.rs` or `<member>/tests/<name>.rs`) -> `--test <target>`
 * - Library unit-test file (`src/.../<name>_test.rs`, `src/.../<name>_tests.rs`, `src/.../tests.rs`) -> `--lib <mod::path::>`
 * Returns null when the file is not a valid Cargo test target.
 */
export function cargoTestTarget(cwd: string, path: string): CargoTestTarget | null {
  if (isRustIntegrationTestPath(path)) {
    const match = /^(?:(.+)\/)?tests\/([^/]+)\.rs$/.exec(path)
    if (!match) return null
    const prefix = match[1] ?? ''
    const stem = match[2]!
    if (!VALID_IDENT.test(stem)) return null
    if (prefix && prefix.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || seg === 'tests')) return null

    const manifestPath = prefix ? join(cwd, prefix, 'Cargo.toml') : join(cwd, 'Cargo.toml')
    const info = manifestPackageInfo(manifestPath)
    if (!info) return null
    if (prefix && !info.name) return null

    const relInPkg = `tests/${stem}.rs`
    const explicit = info.explicitTests.get(relInPkg)
    if (explicit) return prefix ? { kind: 'integration', package: info.name!, target: explicit } : { kind: 'integration', target: explicit }
    if (!info.autotests) return null
    return prefix ? { kind: 'integration', package: info.name!, target: stem } : { kind: 'integration', target: stem }
  }

  if (isRustUnitTestPath(path)) {
    const match = /^(?:(.+)\/)?src\/(.+)\.rs$/.exec(path)
    if (!match) return null
    const prefix = match[1] ?? ''
    const rel = match[2]!
    if (prefix && prefix.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || seg === 'src')) return null

    const pkgDir = prefix ? join(cwd, prefix) : cwd
    const info = manifestPackageInfo(join(pkgDir, 'Cargo.toml'))
    if (!info) return null
    if (prefix && !info.name) return null
    if (!info.hasLib && !lstatSync(join(pkgDir, 'src', 'lib.rs'), { throwIfNoEntry: false })?.isFile()) return null

    const segs = rel.split('/')
    if (segs.at(-1) === 'mod') segs.pop()
    if (!segs.length || !segs.every((seg) => VALID_MOD_SEG.test(seg))) return null
    const filter = `${segs.join('::')}::`
    return prefix ? { kind: 'lib', package: info.name!, filter } : { kind: 'lib', filter }
  }

  return null
}

/** Reads the Rust edition for `filePath` from its nearest `Cargo.toml` or workspace root, defaulting to `'2021'`. */
export function rustEdition(cwd: string, filePath?: string): string {
  const parseEdition = (manifestPath: string): string | null => {
    try {
      if (!lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile()) return null
      const text = readFileSync(manifestPath, 'utf8')
      const pkg = readManifestSection(text, 'package')
      const pkgEd = /^\s*edition\s*=\s*"(\d{4})"/m.exec(pkg)?.[1]
      if (pkgEd && VALID_EDITION.test(pkgEd)) return pkgEd
      const ws = readManifestSection(text, 'workspace.package')
      const wsEd = /^\s*edition\s*=\s*"(\d{4})"/m.exec(ws)?.[1]
      if (wsEd && VALID_EDITION.test(wsEd)) return wsEd
      return null
    } catch {
      return null
    }
  }
  if (filePath) {
    let dir = dirname(filePath)
    while (dir && dir !== '.' && dir !== '/') {
      const found = parseEdition(join(cwd, dir, 'Cargo.toml'))
      if (found) return found
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return parseEdition(join(cwd, 'Cargo.toml')) ?? '2021'
}

interface RustToken {
  kind: 'ident' | 'punct' | 'string' | 'char'
  text: string
  start: number
  end: number
}

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_'
}

function isIdentCont(ch: string): boolean {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9')
}

/**
 * Lexes Rust source into coarse tokens, accurately skipping line comments, nested block comments, normal/byte/C
 * strings, raw strings (`r#"..."#`), and char literals without confusing Rust lifetimes (`'a`) for char quotes.
 */
function lexRust(code: string): RustToken[] {
  const tokens: RustToken[] = []
  let i = 0
  const n = code.length
  while (i < n) {
    const ch = code[i]!
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1
      continue
    }
    // Line comment
    if (ch === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i + 2)
      i = nl < 0 ? n : nl + 1
      continue
    }
    // Nested block comment
    if (ch === '/' && code[i + 1] === '*') {
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (code[i] === '/' && code[i + 1] === '*') {
          depth += 1
          i += 2
        } else if (code[i] === '*' && code[i + 1] === '/') {
          depth -= 1
          i += 2
        } else {
          i += 1
        }
      }
      continue
    }
    // Raw strings: r"...", r#"..."#, br#"..."#, cr#"..."#
    const rawPrefix =
      ch === 'r' ? 1
        : (ch === 'b' || ch === 'c') && code[i + 1] === 'r' ? 2
          : 0
    if (rawPrefix > 0 && (code[i + rawPrefix] === '"' || code[i + rawPrefix] === '#')) {
      const start = i
      let j = i + rawPrefix
      let hashes = 0
      while (j < n && code[j] === '#') {
        hashes += 1
        j += 1
      }
      if (j < n && code[j] === '"') {
        j += 1
        const close = `"${'#'.repeat(hashes)}`
        const found = code.indexOf(close, j)
        i = found < 0 ? n : found + close.length
        tokens.push({ kind: 'string', text: '""', start, end: i })
        continue
      }
    }
    // Byte / C strings: b"...", c"..."
    if ((ch === 'b' || ch === 'c') && code[i + 1] === '"') {
      const start = i
      i += 2
      while (i < n && code[i] !== '"') i += code[i] === '\\' ? 2 : 1
      if (i < n) i += 1
      tokens.push({ kind: 'string', text: '""', start, end: i })
      continue
    }
    // Byte char literal: b'a', b'\n'
    if (ch === 'b' && code[i + 1] === "'") {
      const start = i
      i += 2
      if (code[i] === '\\') i += 2
      while (i < n && code[i] !== "'" && code[i] !== '\n') i += 1
      if (i < n && code[i] === "'") i += 1
      tokens.push({ kind: 'char', text: "''", start, end: i })
      continue
    }
    // Normal string literal
    if (ch === '"') {
      const start = i
      i += 1
      while (i < n && code[i] !== '"') i += code[i] === '\\' ? 2 : 1
      if (i < n) i += 1
      tokens.push({ kind: 'string', text: '""', start, end: i })
      continue
    }
    // Char literal vs lifetime ('a, 'static, '_)
    if (ch === "'") {
      const start = i
      if (code[i + 1] === '\\') {
        i += 2
        while (i < n && code[i] !== "'" && code[i] !== '\n') i += 1
        if (i < n && code[i] === "'") i += 1
        tokens.push({ kind: 'char', text: "''", start, end: i })
        continue
      }
      if (i + 2 < n && code[i + 2] === "'" && code[i + 1] !== '\n') {
        i += 3
        tokens.push({ kind: 'char', text: "''", start, end: i })
        continue
      }
      // Lifetime token: skip `'ident`
      i += 1
      while (i < n && isIdentCont(code[i]!)) i += 1
      tokens.push({ kind: 'ident', text: code.slice(start, i), start, end: i })
      continue
    }
    // Raw identifier `r#ident`
    if (ch === 'r' && code[i + 1] === '#' && i + 2 < n && isIdentStart(code[i + 2]!)) {
      const start = i
      i += 2
      while (i < n && isIdentCont(code[i]!)) i += 1
      tokens.push({ kind: 'ident', text: code.slice(start, i), start, end: i })
      continue
    }
    // Identifier / keyword
    if (isIdentStart(ch)) {
      const start = i
      i += 1
      while (i < n && isIdentCont(code[i]!)) i += 1
      tokens.push({ kind: 'ident', text: code.slice(start, i), start, end: i })
      continue
    }
    // Two-char punctuation (`::`, `->`, `=>`)
    const two = code.slice(i, i + 2)
    if (two === '::' || two === '->' || two === '=>') {
      tokens.push({ kind: 'punct', text: two, start: i, end: i + 2 })
      i += 2
      continue
    }
    tokens.push({ kind: 'punct', text: ch, start: i, end: i + 1 })
    i += 1
  }
  return tokens
}

function lineStartsOf(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') starts.push(i + 1)
  }
  return starts
}

function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid]! <= offset) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

function skipBalanced(tokens: readonly RustToken[], startIndex: number, openChar: string, closeChar: string): number {
  if (tokens[startIndex]?.text !== openChar) return startIndex
  let depth = 0
  for (let i = startIndex; i < tokens.length; i += 1) {
    const t = tokens[i]!.text
    if (t === openChar) depth += 1
    else if (t === closeChar) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function isCfgTestAttr(tokens: readonly RustToken[], hashIdx: number): { endIdx: number; isTest: boolean } {
  // `# [ ... ]` or `# ! [ ... ]`
  let bracketIdx = hashIdx + 1
  if (tokens[bracketIdx]?.text === '!') bracketIdx += 1
  if (tokens[bracketIdx]?.text !== '[') return { endIdx: hashIdx, isTest: false }
  const endIdx = skipBalanced(tokens, bracketIdx, '[', ']')
  if (endIdx < 0) return { endIdx: tokens.length - 1, isTest: false }
  const inner = tokens.slice(bracketIdx + 1, endIdx).map((t) => t.text).join('')
  const isTest = inner === 'cfg(test)' || inner === 'test' || inner.endsWith('::test') || inner.startsWith('test(') || inner.includes('::test(')
  return { endIdx, isTest }
}

const FN_MODIFIERS = new Set(['pub', 'default', 'const', 'async', 'unsafe', 'extern'])

/**
 * Extracts all non-test Rust function definitions with bodies from `text`, preserving enclosing `mod` and `impl`
 * qualifier names and skipping `#[cfg(test)]` / `#[test]` items and blocks.
 */
export function rustFunctionsIn(text: string): RustFunction[] {
  const tokens = lexRust(text)
  const starts = lineStartsOf(text)
  const functions: RustFunction[] = []

  const walk = (from: number, to: number, scope: readonly string[]) => {
    let i = from
    let skipNextItem = false
    while (i < to) {
      const tok = tokens[i]!
      // Attributes: `#[...]` / `#![...]`
      if (tok.text === '#') {
        const attr = isCfgTestAttr(tokens, i)
        if (attr.isTest) skipNextItem = true
        i = attr.endIdx + 1
        continue
      }
      // Skip stray braces / semicolons
      if (tok.text === ';') {
        skipNextItem = false
        i += 1
        continue
      }
      if (tok.text === '{') {
        const close = skipBalanced(tokens, i, '{', '}')
        i = close < 0 ? to : close + 1
        skipNextItem = false
        continue
      }

      // Scan leading modifiers (`pub`, `pub(crate)`, `async`, `unsafe`, `const`, `extern "C"`)
      const itemStartIdx = i
      while (i < to) {
        const cur = tokens[i]!
        if (cur.kind === 'ident' && FN_MODIFIERS.has(cur.text)) {
          i += 1
          if (cur.text === 'pub' && tokens[i]?.text === '(') {
            const close = skipBalanced(tokens, i, '(', ')')
            i = close < 0 ? to : close + 1
          } else if (cur.text === 'extern' && tokens[i]?.kind === 'string') {
            i += 1
          }
          continue
        }
        break
      }
      if (i >= to) break
      const kw = tokens[i]!

      // `mod name { ... }` or `mod name;`
      if (kw.kind === 'ident' && kw.text === 'mod' && tokens[i + 1]?.kind === 'ident') {
        const modName = tokens[i + 1]!.text
        const after = i + 2
        if (tokens[after]?.text === '{') {
          const close = skipBalanced(tokens, after, '{', '}')
          if (close < 0) break
          if (!skipNextItem) walk(after + 1, close, [...scope, modName])
          skipNextItem = false
          i = close + 1
          continue
        }
        skipNextItem = false
        i = after
        continue
      }

      // `impl ... Type { ... }`
      if (kw.kind === 'ident' && kw.text === 'impl') {
        let j = i + 1
        let targetName: string | null = null
        let sawFor = false
        let depthAngle = 0
        while (j < to) {
          const t = tokens[j]!
          if (t.text === '<') depthAngle += 1
          else if (t.text === '>' && depthAngle > 0) depthAngle -= 1
          else if (depthAngle === 0 && t.text === '{') break
          else if (depthAngle === 0 && t.text === ';') break
          else if (depthAngle === 0 && t.kind === 'ident') {
            if (t.text === 'for') {
              sawFor = true
              targetName = null
            } else if (t.text === 'where') {
              // Stop capturing type name at `where`
              while (j < to && tokens[j]!.text !== '{' && tokens[j]!.text !== ';') j += 1
              break
            } else if (sawFor || !targetName) {
              targetName = t.text
            } else if (tokens[j - 1]?.text === '::') {
              targetName = t.text
            }
          }
          j += 1
        }
        if (j < to && tokens[j]!.text === '{') {
          const close = skipBalanced(tokens, j, '{', '}')
          if (close < 0) break
          if (!skipNextItem) walk(j + 1, close, targetName ? [...scope, targetName] : scope)
          skipNextItem = false
          i = close + 1
          continue
        }
        skipNextItem = false
        i = j + 1
        continue
      }

      // `fn name ... { ... }`
      if (kw.kind === 'ident' && kw.text === 'fn' && tokens[i + 1]?.kind === 'ident') {
        const name = tokens[i + 1]!.text
        let j = i + 2
        let parenDone = false
        let depthAngle = 0
        while (j < to) {
          const t = tokens[j]!
          if (!parenDone) {
            if (t.text === '<') depthAngle += 1
            else if (t.text === '>' && depthAngle > 0) depthAngle -= 1
            else if (depthAngle === 0 && t.text === '(') {
              const closeParen = skipBalanced(tokens, j, '(', ')')
              if (closeParen < 0) break
              j = closeParen + 1
              parenDone = true
              continue
            }
            j += 1
            continue
          }
          if (t.text === '{' || t.text === ';') break
          if (t.text === '(') {
            const close = skipBalanced(tokens, j, '(', ')')
            if (close < 0) break
            j = close + 1
            continue
          }
          j += 1
        }
        if (parenDone && j < to && tokens[j]!.text === '{') {
          const close = skipBalanced(tokens, j, '{', '}')
          if (close < 0) break
          if (!skipNextItem) {
            const startOffset = tokens[itemStartIdx]!.start
            const bodyOpen = tokens[j]!.start
            const bodyClose = tokens[close]!.start
            const symbol = scope.length ? `${scope.join('::')}::${name}` : name
            functions.push({
              symbol,
              name,
              startLine: lineAt(starts, startOffset),
              endLine: lineAt(starts, bodyClose),
              bodyOpen,
              bodyClose,
            })
          }
          skipNextItem = false
          i = close + 1
          continue
        }
        skipNextItem = false
        i = j + 1
        continue
      }

      // Advance past non-fn statement/item
      skipNextItem = false
      i = itemStartIdx + 1
    }
  }

  walk(0, tokens.length, [])
  return functions
}

/** Replaces a Rust function's `{ ... }` body in `[start, end]` with `{ panic!("<marker>"); }`. */
export function probeRust(text: string, start: number, end: number, marker: string): { text: string } | { why: string } {
  const fns = rustFunctionsIn(text)
  const match = fns.find((fn) => fn.startLine >= start && fn.endLine <= end)
    ?? fns.find((fn) => fn.startLine <= start && fn.endLine >= end)
  if (!match) return { why: `no Rust fn body to replace was found in lines ${start} to ${end}.` }
  return {
    text: `${text.slice(0, match.bodyOpen + 1)} panic!("${marker}"); ${text.slice(match.bodyClose)}`,
  }
}

const RUST_PARSE_TIMEOUT_MS = 20_000

/** Syntax-only Rust parse check via `rustfmt --edition <edition> --emit stdout` (zero compilation, zero execution). */
export async function rustParses(texts: readonly string[], edition = '2021', rustfmtBin = rustfmtProgram()): Promise<boolean[] | null> {
  if (!rustfmtBin) return null
  const answers: boolean[] = []
  const env = cleanCargoEnv(
    {
      PATH: process.env.PATH ?? '',
      ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
      ...(process.env.CARGO_HOME ? { CARGO_HOME: process.env.CARGO_HOME } : {}),
      ...(process.env.RUSTUP_HOME ? { RUSTUP_HOME: process.env.RUSTUP_HOME } : {}),
    },
    rustfmtBin,
  )
  for (let i = 0; i < texts.length; i += 1) {
    const run = await runProgram(rustfmtBin, ['--edition', edition, '--emit', 'stdout'], {
      cwd: tmpdir(),
      env,
      timeoutMs: RUST_PARSE_TIMEOUT_MS,
      input: texts[i]!,
    })
    if (!run.started || run.timedOut) return null
    const ok = run.code === 0
    answers.push(ok)
    if (i === 0 && !ok && texts.length > 1) {
      while (answers.length < texts.length) answers.push(false)
      return answers
    }
  }
  return answers
}

/** True when `cwd` holds a `Cargo.toml` regular file. */
export const hasCargoManifest = (cwd: string): boolean => existsSync(join(cwd, 'Cargo.toml'))
