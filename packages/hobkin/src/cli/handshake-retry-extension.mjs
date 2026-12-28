import { fileURLToPath } from 'node:url';

export const HANDSHAKE_FAILURE = 'EPROTO: The TLS handshake failed. Does the server speak TLS on this port?';
export const RETRYABLE_HANDSHAKE_FAILURE = `Network error: ${HANDSHAKE_FAILURE}`;

/** Whether a provider error message is the exact Bun/Codex TLS handshake failure, before or after classification. */
export const isHandshakeFailure = message =>
  message === HANDSHAKE_FAILURE || message === RETRYABLE_HANDSHAKE_FAILURE;

/** The path Pi loads with `--extension` for every tool-enabled Hobkin run (`harnesses.mjs`). */
export const handshakeRetryExtension = fileURLToPath(import.meta.url);

const registered = new WeakSet();

/**
 * Pi retries "Network error" from the last tool result, but does not recognize Bun's bare TLS handshake diagnostic.
 * Classify at most one consecutive empty OpenAI Codex handshake failure without a responseId so Pi's own bounded
 * retry, backoff, cancellation and history omission run without replaying completed tools. Reset after forward
 * progress (a non-error assistant message) or when the run settles.
 */
export default function handshakeRetry(pi) {
  if (registered.has(pi)) return;
  registered.add(pi);
  let classified = false;
  pi.on('agent_settled', () => { classified = false; });
  pi.on('message_end', ({ message }) => {
    if (message?.role !== 'assistant') return;
    if (message.stopReason !== 'error') {
      classified = false;
      return;
    }
    if (classified || message.provider !== 'openai-codex' || message.api !== 'openai-codex-responses'
      || !Array.isArray(message.content) || message.content.length !== 0
      || message.responseId || message.errorMessage !== HANDSHAKE_FAILURE) return;
    classified = true;
    return { message: { ...message, errorMessage: RETRYABLE_HANDSHAKE_FAILURE } };
  });
}
