/** Reserved for a direct submit from the native main Chat composer, never a model or shell command. */
export const BLOG_ILLUSTRATION_USAGE = 'Use /illustrate /absolute/blog/folder :: illustration brief'
export const BLOG_ILLUSTRATION_LIFETIME_MS = 30_000

export type BlogIllustrationResult = { id: string; run: string }

export const isBlogIllustrationCommand = (input: string): boolean => /^\s*\/illustrate(?:\s|$)/u.test(input)

export function parseBlogIllustration(input: string): { cwd: string; text: string } | null {
  if (new TextEncoder().encode(input).byteLength > 12_288) return null
  const match = /^\/illustrate (\/[^\r\n]+?) :: ([\s\S]+)$/u.exec(input)
  if (!match) return null
  const [, cwd, text] = match
  if (!cwd || cwd !== cwd.trimEnd() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(cwd) || !text?.trim() || text.trimStart().startsWith('/')) return null
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) return null
  return { cwd, text }
}
