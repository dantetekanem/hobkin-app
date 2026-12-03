/**
 * hobkin's request folders (`src/cli/hobkin-tell.mjs`) and the `hobkin review` command's (`src/cli/review-command.mjs`),
 * typed here because hobkin ships plain JavaScript. A command in a turn's shell writes a request in the home, and the
 * host takes and answers it. hobkin stays the owner of all of it.
 */

declare module 'hobkin/src/cli/hobkin-tell.mjs' {
  /** A folder under the home's `runtime/` that a command hands requests through, made when missing. */
  export function requestFolder(root: string, name: string): string
  /** The requests waiting in a folder, each taken once. One that cannot be read comes back as null. */
  export function takeRequests(root: string, name: string, now?: number): { id: string; request: unknown }[]
  /** The answer the waiting command reads: the value, or its refusal in plain words. */
  export function answerRequest(root: string, name: string, id: string, answer: { ok: true; value: unknown } | { ok: false; error: string }): void
}

declare module 'hobkin/src/cli/review-command.mjs' {
  /** The request folder `hobkin review` hands its requests through. */
  export const REVIEW_REQUESTS: string
}
