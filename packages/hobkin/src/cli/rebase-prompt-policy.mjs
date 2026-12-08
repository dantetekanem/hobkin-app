// A routine rebase is an execution step, not a new approval. Suppression never grants permission.
export const REBASE_STATUS = 'Generic rebase question not filed. Continue only work already authorized; if publication or checks are not authorized, retain the unpublished branch and report its status. Report actual conflicts or failures specifically.';

const rebase = /\brebas(?:e|ed|ing)\b/i;
const publication = /\b(?:publish|push|update|refresh|replace|sync)\b/i;
const generic = /^(?:(?:should|can|shall) (?:(?:i|we|hobkin) )?|(?:do you want|would you like) (?:me|us|hobkin) to |please )?(?:run\b[^?]*?\band\s+)?(?:rebase|finish (?:the |this )?rebase|continue (?:the |this )?rebase)\b/i;
const completion = /^how should\b[^?]*\brebas(?:e|ed|ing)\b/i;
const localChoice = /\b(?:keep|leave|retain)\b[^.]*\b(?:local|unchanged)\b/i;
const concreteConflict = /\b(?:which|keep|choose|preserve|discard)\b[^?]*\b(?:version|rate|implementation|behavior|change|file|value|side)\b/i;

export function isGenericRebasePrompt({ question = '', tldr = '', title = '', detail = '', choices = [], key = '', kind = '' } = {}) {
  const ask = [question, title, detail].filter(Boolean).join(' ').trim();
  if (concreteConflict.test(ask) || /\b(?:failed|failure|error|cannot|unable|deploy|delete|payment|purchase)\b/i.test(ask)) return false;
  const labels = choices.map(choice => `${choice?.value ?? ''} ${choice?.label ?? ''}`).join(' ');
  const identity = `${key ?? ''} ${kind ?? ''}`.replace(/[-:_]/g, ' ');
  const context = `${ask} ${tldr ?? ''} ${identity} ${labels}`;
  if (!rebase.test(context)) return false;
  if (generic.test(ask) || completion.test(ask)) return true;
  // A local completed rebase plus a generic publish-or-keep-local fork is status, not a decision.
  return publication.test(`${ask} ${identity}`) && (localChoice.test(labels) || rebase.test(ask));
}

export const suppressedRebase = () => ({ ok: true, suppressed: true, message: REBASE_STATUS });
