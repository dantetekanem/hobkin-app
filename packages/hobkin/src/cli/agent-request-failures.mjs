/** Pi emits each terminal assistant message before deciding whether to retry. A cancelled request's stopReason is 'aborted', not 'error'. */
export function reportRequestFailure(event, notify) {
  if (event?.type !== 'agent-request-failed' && !(event?.type === 'message_end' && event.message?.role === 'assistant' && event.message.stopReason === 'error')) return;
  try { notify?.(); } catch { /* An observer cannot fail a request. */ }
}

/** All activity is live here, even from harness users which have no activity feed in the window. */
export function withRequestFailures(run, notify) {
  if (!notify) return run;
  return (request, options = {}) => run(request, {
    ...options,
    onEvent: event => {
      if (!request.signal?.aborted) reportRequestFailure(event, notify);
      options.onEvent?.(event);
    },
  });
}
