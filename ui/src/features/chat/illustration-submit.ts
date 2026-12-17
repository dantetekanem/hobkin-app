import { BLOG_ILLUSTRATION_USAGE, isBlogIllustrationCommand, parseBlogIllustration, type BlogIllustrationResult } from '#shared/protocol/blog-illustration.ts'

export function illustrationSubmit(launch: (request: string) => Promise<BlogIllustrationResult>) {
  let pending = false
  return async (event: Pick<Event, 'isTrusted'> & { repeat?: boolean }, request: string, hasAttachments: boolean) => {
    if (!event.isTrusted || event.repeat || pending || !isBlogIllustrationCommand(request)) return null
    const exact = request.trim()
    if (hasAttachments || !parseBlogIllustration(exact)) throw Error(BLOG_ILLUSTRATION_USAGE)
    pending = true
    try { return await launch(exact) }
    finally { pending = false }
  }
}
