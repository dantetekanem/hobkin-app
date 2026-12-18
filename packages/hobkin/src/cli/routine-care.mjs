import { fileActionItem, openDecisions, readAllDecisions } from './decisions.mjs';

const TEMPLATE_KEY = 'care:template:';
const NEW_TEMPLATE = [{ value: 'try', label: 'Set one up with hobkin' }, { value: 'no', label: 'Not for me' }];
const NEW_TEMPLATES = [{ value: 'some', label: 'Set some up with hobkin' }, { value: 'no', label: 'Not for me' }];
// An action item's text is cut at 1000 characters, so a long list names the templates by title alone rather than lose its end.
const LONGEST_LIST = 1000;
const NEWER_TEMPLATE = [{ value: 'update', label: 'Bring it into my routine' }, { value: 'no', label: 'I do not use it' }];

/** What each answer asks the main agent to do, in the user's words. Every other answer only closes the item. */
export const ROUTINE_ASKS = {
  try: 'Set up a routine from this template with me.',
  some: 'Set up routines from some of these templates with me.',
  update: 'Bring the newer version of this template into my routine.',
};

// "Not for me" applies to each template in the offer, even in a different bundle or at a new version.
function templateDecisionIndex(root) {
  const declinedTemplates = new Set();
  const latestByKey = new Map();
  for (const decision of readAllDecisions(root)) {
    if (!decision.answeredAt) continue;
    if (decision.key !== undefined) {
      const current = latestByKey.get(decision.key);
      if (!current || decision.answeredAt.localeCompare(current.answeredAt) >= 0) {
        latestByKey.set(decision.key, decision);
      }
    }
    const { answer, answerTo, evidence } = decision;
    if (answerTo?.kind !== 'routines' || answer !== 'no' || evidence) continue;
    if (answerTo.subject === 'template' && typeof answerTo.id === 'string') {
      declinedTemplates.add(answerTo.id);
    } else if (answerTo.subject === 'templates' && Array.isArray(answerTo.ids)) {
      for (const entry of answerTo.ids) {
        if (typeof entry !== 'string') continue;
        const at = entry.indexOf('@');
        if (at > 0) declinedTemplates.add(entry.slice(0, at));
      }
    }
  }
  return { declinedTemplates, latestByKey };
}

const lowerFirst = text => text.charAt(0).toLowerCase() + text.slice(1);

function newTemplateItem(template) {
  return {
    key: `${TEMPLATE_KEY}${template.id}:${template.version}`,
    title: `Try the ${template.title} template`,
    detail: `${template.summary} It fits ${lowerFirst(template.fits)}`,
    choices: NEW_TEMPLATE,
    answerTo: { kind: 'routines', subject: 'template', id: template.id, file: template.file },
  };
}

/** Several new templates from one update are one item, so an update never fills Action Items. Its key is the set it lists. */
function newTemplatesItem(templates) {
  const ids = templates.map(({ id, version }) => `${id}@${version}`).toSorted();
  const withSummaries = templates.map(({ title, summary }) => `- ${title}: ${summary}`).join('\n');
  const titlesOnly = templates.map(({ title }) => `- ${title}`).join('\n');
  return {
    key: `${TEMPLATE_KEY}new:${ids.join(',')}`,
    title: `${templates.length} new routine templates`,
    detail: withSummaries.length <= LONGEST_LIST ? withSummaries : titlesOnly,
    choices: NEW_TEMPLATES,
    answerTo: { kind: 'routines', subject: 'templates', ids },
  };
}

function newerTemplateItem(template) {
  return {
    key: `${TEMPLATE_KEY}${template.id}:${template.version}`,
    title: `The ${template.title} template has a newer version`,
    detail: `${template.summary} A routine made from the older version keeps working as it is until you bring the change in.`,
    choices: NEWER_TEMPLATE,
    answerTo: { kind: 'routines', subject: 'template', id: template.id, file: template.file },
  };
}

/** Return just the templates filed this time, so Chat never re-offers a declined or duplicate item. */
export function fileTemplateNews(root, { added = [], updated = [] }, now = Date.now()) {
  const waiting = new Set(openDecisions(root).map(({ key }) => key));
  const { declinedTemplates, latestByKey } = templateDecisionIndex(root);
  const eligible = template => !declinedTemplates.has(template.id);
  const file = item => {
    const earlier = latestByKey.get(item.key) ?? null;
    if (waiting.has(item.key) || (earlier && !earlier.evidence)) return false;
    fileActionItem(root, { ...item, from: 'hobkin' }, now);
    waiting.add(item.key);
    return true;
  };

  const fresh = added.filter(eligible);
  const bundle = fresh.length > 1 ? newTemplatesItem(fresh) : fresh.length ? newTemplateItem(fresh[0]) : null;
  return {
    added: bundle && file(bundle) ? fresh : [],
    updated: updated.filter(template => eligible(template) && file(newerTemplateItem(template))),
  };
}
