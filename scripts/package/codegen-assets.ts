import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'

const ASSETS_FOLDER = 'tauri-codegen-assets'

/** Finds every `hobkin-<hash>/out/tauri-codegen-assets` folder under Cargo's `release/build` directory. */
export function findCodegenAssetDirs(buildDir: string): string[] {
  if (!existsSync(buildDir)) return []
  const dirs: string[] = []
  for (const entry of readdirSync(buildDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('hobkin-')) continue
    const assetsDir = join(buildDir, entry.name, 'out', ASSETS_FOLDER)
    if (existsSync(assetsDir)) dirs.push(assetsDir)
  }
  return dirs.sort()
}

/**
 * Deletes cached `tauri-codegen-assets` before a release build.
 *
 * `tauri-codegen` writes each brotli file directly to its final path and skips it on later builds if the file exists,
 * so an interrupted build leaves a 0-byte or truncated asset that silently falls back to `index.html` at runtime.
 */
export function clearCodegenAssets(buildDir: string): number {
  const dirs = findCodegenAssetDirs(buildDir)
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  return dirs.length
}

export interface CodegenAssetCheck {
  files: number
  problems: string[]
}

/** Verifies every brotli-compressed frontend asset generated for `hobkin` is non-empty and decompresses cleanly. */
export function verifyCodegenAssets(buildDir: string): CodegenAssetCheck {
  const dirs = findCodegenAssetDirs(buildDir)
  if (dirs.length === 0) {
    return { files: 0, problems: ['No tauri-codegen-assets directory was generated under release/build/hobkin-*.'] }
  }
  let files = 0
  const problems: string[] = []
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      files += 1
      const file = join(dir, entry.name)
      const raw = readFileSync(file)
      if (raw.length === 0) {
        problems.push(`${entry.name}: empty brotli asset (0 bytes)`)
        continue
      }
      try {
        brotliDecompressSync(raw)
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        problems.push(`${entry.name}: corrupt brotli asset (${message})`)
      }
    }
  }
  if (files === 0) problems.push('tauri-codegen-assets contains no compressed frontend files.')
  return { files, problems }
}
