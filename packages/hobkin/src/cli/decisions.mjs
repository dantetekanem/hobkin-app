import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readDismissedActionIds } from './action-dismissal.mjs';
import { readEvents, recordEvent } from './events.mjs';
import { readVersioned } from './file-version.mjs';
import { isGuardedKind } from './outward.mjs';
import { findAnswerRule, saveStandingRule } from './standing-rules.mjs';
import { isGenericRebasePrompt, suppressedRebase } from './rebase-prompt-policy.mjs';

/** How long a question from a routine or work mode stays on screen before it joins the Action Items tab. */
export const QUESTION_WAIT_MS = 30000;

const LONGEST_TLDR = 100;
const LONGEST_QUESTION = 1000;
const LONGEST_LABEL = 80;
const LONGEST_REASON = 300;
const LONGEST_FROM = 80;
const FEWEST_CHOICES = 2;
const MOST_CHOICES = 6;
const DAY_MS = 86400000;
const REMEMBERED_MS = 30 * DAY_MS;
const MOST_LINKS = 6;
const LONGEST_URL = 2048;
const SURE = ['high', 'medium', 'low'];
const KIND = /^[a-z0-9][a-z0-9-]{0,63}$/;
const LONGEST_RULE = 300;
// What a card says about itself besides its question (075): how sure the asker is, whether it can be undone, when it takes its pick, which
// class it belongs to so precedents can match it, and whether its answer should become a standing rule, said back in `rule`.
const CARD_FIELDS = ['sure', 'reversible', 'deadline', 'kind', 'learn', 'rule'];
// Hobkin adds one choice to a learn card, the one that keeps its rule, so the asker gives one fewer than any other card may.
const ALWAYS = 'always';
const MOST_LEARN_CHOICES = MOST_CHOICES - 1;

const logPath = root => join(root, 'decisions.jsonl');

const firstSentence = text => /^.*?[.?!](?=\s|$)/.exec(text)?.[0] ?? text;
const shortChoice = ({ value, label }) => ({ value, label: String(label).slice(0, LONGEST_LABEL) });
const shortReason = text => text?.trim().slice(0, LONGEST_REASON) || null;
const tldrFrom = ({ tldr, question }) => (tldr?.trim() || firstSentence(question.trim())).slice(0, LONGEST_TLDR);
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g;
// The main agent reads a link as it was filed, so one that could carry a terminal sequence is refused rather than cleaned.
const webAddress = url => {
  if (typeof url !== 'string' || url.length > LONGEST_URL || url.search(CONTROLS) !== -1) return false;
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
};
const shortLink = ({ label, url }) => {
  const { href, hostname } = new URL(url);
  return { label: String(label ?? '').replace(CONTROLS, ' ').trim().slice(0, LONGEST_LABEL) || hostname, url: href };
};

function appendMany(root, events) {
  if (!events.length) return;
  appendFileSync(logPath(root), events.map(event => `${JSON.stringify(event)}\n`).join(''), { mode: 0o600 });
}

function append(root, event) {
  appendMany(root, [event]);
}

function assertCard({ sure, reversible, deadline, kind, learn, rule, recommended }, now) {
  if (sure !== undefined && !SURE.includes(sure)) throw Error('`sure` is high, medium or low.');
  if (reversible !== undefined && typeof reversible !== 'boolean') throw Error('`reversible` is true or false.');
  if (deadline !== undefined && !(Date.parse(deadline) > now)) throw Error('`deadline` is a time still to come, such as 2026-11-26T17:00:00Z.');
  if (kind !== undefined && (typeof kind !== 'string' || !KIND.test(kind))) throw Error('`kind` is a short class in lowercase words joined by hyphens, such as merge-small-fix.');
  if (learn !== undefined && typeof learn !== 'boolean') throw Error('`learn` is true or false.');
  if (rule !== undefined && (typeof rule !== 'string' || !rule.trim() || rule.length > LONGEST_RULE)) throw Error(`\`rule\` is one sentence of up to ${LONGEST_RULE} characters.`);
  if (!learn) return;
  if (!kind) throw Error('`learn` needs `kind`, so the rule can match later cases.');
  if (!rule) throw Error('`learn` needs `rule`, the sentence that says the rule back, such as "From now on, ...".');
  if (!recommended) throw Error('`learn` needs `recommended`, the choice the rule would take.');
}

function assertDecision({ question, choices, recommended, ...card }, now = Date.now()) {
  if (typeof question !== 'string' || !question.trim()) throw Error('A decision needs a question.');
  const values = new Set((choices ?? []).map(choice => choice?.value));
  const complete = (choices ?? []).every(choice => choice?.value && choice?.label);
  const fits = choices?.length >= FEWEST_CHOICES && choices.length <= MOST_CHOICES;
  if (!complete || !fits || values.size !== choices.length) throw Error(`A decision needs ${FEWEST_CHOICES} to ${MOST_CHOICES} distinct choices, each with a value and a label.`);
  if (recommended && !values.has(recommended)) throw Error('`recommended` has to be the value of one of its choices.');
  assertCard({ ...card, recommended }, now);
  if (card.learn && (choices.length > MOST_LEARN_CHOICES || values.has(ALWAYS))) {
    throw Error(`A learn card gives up to ${MOST_LEARN_CHOICES} choices, none of them \`${ALWAYS}\`, because Hobkin adds the one that keeps the rule.`);
  }
}

/**
 * The choice Hobkin adds to a learn card, last, so the user sees the rule before keeping it: the card's pick, and that rule from now on. The
 * label is the whole rule, never cut.
 */
const alwaysChoice = rule => ({ value: ALWAYS, label: `Always: ${rule.trim()}` });

/** Whose questions a standing rule answers, as its match names them: one routine's, or one other session's by its name. A work run has none. */
function ruleAsker({ answerTo, from }) {
  if (answerTo?.kind === 'routine' && answerTo.id) return `routine:${answerTo.id}`;
  if (answerTo?.kind === 'outside' && from) return `outside:${from}`;
  return null;
}

/** A rule could answer this card when it comes again: it has a kind and an asker, it can be undone, and its kind is not guarded (`outward.mjs`). */
export function ruleCouldAnswer(decision) {
  if (!decision.kind || !ruleAsker(decision)) return false;
  return decision.reversible !== false && !isGuardedKind(decision.kind);
}

/**
 * Every card field as kept: a deadline as one ISO time, a rule trimmed, and null for one not given. A filing writes them all, so one filed
 * again under its key says only what it says now and keeps no deadline from before.
 */
function cardFields(decision) {
  const fields = Object.fromEntries(CARD_FIELDS.map(name => [name, decision[name] ?? null]));
  if (fields.deadline) fields.deadline = new Date(fields.deadline).toISOString();
  if (fields.rule) fields.rule = fields.rule.trim();
  return fields;
}

/**
 * A filed question names what it is about only as hashes, so the questions view can count one asked again after its answer without any words:
 * its key as `topic`, and, when a standing rule could have settled it, its asker's kind as `kindTopic`.
 */
const hashOf = text => createHash('sha256').update(text).digest('hex').slice(0, 12);

function topicsOf(decision) {
  const topics = {};
  if (decision.key) topics.topic = hashOf(`key:${decision.key}`);
  if (ruleCouldAnswer(decision)) topics.kindTopic = hashOf(`kind:${ruleAsker(decision)}:${decision.kind}`);
  return topics;
}

// Every tick asks for the log many times over, so it is folded once per version of the file (`file-version.mjs`).
const folded = new Map();
const readFolded = root => readVersioned(folded, logPath(root), () => foldLog(root), 64);
const readAll = root => readFolded(root).all;

function foldLog(root) {
  const file = logPath(root);
  if (!existsSync(file)) return { all: [], openUnretired: [], needsRetirement: [] };
  const byId = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const event = JSON.parse(line);
      const previous = byId.get(event.id);
      // The first annotation wins even if two local invocations both saw an unannotated card.
      if (previous?.reviewEvidence && event.reviewEvidence) continue;
      byId.set(event.id, { ...previous, ...event });
    } catch {
      // A line cut short by a crash costs that line and nothing else.
    }
  }
  const all = [...byId.values()];
  const openUnretired = [];
  const needsRetirement = [];
  for (const decision of all) {
    if (decision.answer !== undefined || decision.retiredAt) continue;
    const evidence = retirementReason(decision);
    if (evidence) {
      needsRetirement.push({ id: decision.id, evidence });
    } else {
      openUnretired.push({
        ...decision,
        defaultsAt: !decision.handedAt && isDueAt(Infinity)(decision) ? decision.deadline : null,
      });
    }
  }
  return { all, openUnretired, needsRetirement };
}

// Retire old offers by their source, never by words that might also occur in a real action.
function retirementReason(decision) {
  if (isGenericRebasePrompt(decision)) return 'Generic rebase question retired without an answer or authorization.';
  const { answerTo, key } = decision;
  if (answerTo?.kind === 'autonomy') return 'Automatic autonomy promotion questions retired.';
  if (answerTo?.kind === 'routines' && answerTo.subject === 'routine'
    && typeof key === 'string' && key.startsWith('care:routine:') && /:(unread|quiet)$/.test(key)) {
    return 'Routine report statistics no longer require a decision.';
  }
  return null;
}

/** Fast read-only probe against the versioned cache: whether any open decision carries one of `kinds`. */
export function hasOpenDecisionKind(root, ...kinds) {
  const { openUnretired } = readFolded(root);
  return openUnretired.some(({ answerTo }) => kinds.includes(answerTo?.kind));
}

/** Retired offers stay in history without a user answer. Only open questions can take a default or receive a reply. */
export function openDecisions(root) {
  const { openUnretired, needsRetirement } = readFolded(root);
  if (needsRetirement.length) {
    const retiredAt = new Date().toISOString();
    appendMany(root, needsRetirement.map(({ id, evidence }) => ({ id, retiredAt, evidence })));
  }
  return openUnretired.map(decision => ({ ...decision }));
}

/** What waits on the user: open, less what they handed to the main agent, which closes it once it is done. */
export const waitingDecisions = root => openDecisions(root).filter(({ handedAt }) => !handedAt);

const REVIEW_PREFIX = 'evidence-review:';
const REVIEW_CHOICES = Object.freeze([
  Object.freeze({ value: 'retire', label: 'Retire this card' }),
  Object.freeze({ value: 'retain', label: 'Retain without changes' }),
]);
const reviewable = ({ handedAt, answerTo }) => Boolean(handedAt) && answerTo?.kind === 'action' && !answerTo.risk && !answerTo.yolo;
const reviewRef = id => `${REVIEW_PREFIX}${id}`;
export const isEvidenceReviewRef = id => id.startsWith(REVIEW_PREFIX);

function evidenceCard(decision) {
  const { reviewEvidence, retainedEvidence, id } = decision;
  if (!reviewable(decision) || !reviewEvidence || retainedEvidence) return null;
  return {
    ...decision,
    // A view reference, not a new filed card. Its receipt must not collide with the original handoff.
    id: reviewRef(id),
    changed: reviewEvidence,
    choices: REVIEW_CHOICES,
    recommended: null,
    why: null,
    deadline: null,
    defaultsAt: null,
    learn: null,
    rule: null,
    shown: true,
    evidenceReview: true,
  };
}

export const actionDecisions = root => openDecisions(root).flatMap(decision => {
  if (!decision.handedAt) return [decision];
  const card = evidenceCard(decision);
  return card ? [card] : [];
});

function findEvidenceReview(root, ref) {
  const decision = findOpenDecision(root, ref.slice(REVIEW_PREFIX.length));
  const card = evidenceCard(decision);
  if (!card || card.id !== ref) throw Error('That evidence review is no longer current.');
  return { decision, card };
}

export function findActionDecision(root, id) {
  return isEvidenceReviewRef(id) ? findEvidenceReview(root, id).card : findOpenDecision(root, id);
}

/** Recording later facts does not answer, refile, or dispatch the original action. */
function annotateAction(root, id, evidence) {
  if (typeof evidence !== 'string' || !evidence.trim() || evidence.trim().length > LONGEST_REASON || /[\x00-\x1f\x7f-\x9f]/.test(evidence.trim())) {
    throw Error(`Evidence must be one line of up to ${LONGEST_REASON} characters.`);
  }
  const decision = findOpenDecision(root, id);
  if (!reviewable(decision)) throw Error('Only an open handed-off action can receive an evidence review.');
  const text = evidence.trim();
  const current = decision.reviewEvidence;
  if (current && current !== text) throw Error('This action already has later evidence.');
  if (!current) {
    append(root, { id, reviewEvidence: text });
    if (recordedDecision(root, id).reviewEvidence !== text) throw Error('This action already has later evidence.');
  }
  return { ok: true, id, review: reviewRef(id), changed: !current };
}

/** Only dispositions are accepted; none go to the original asker. */
export function chooseEvidenceReview(root, ref, value, now) {
  const { decision, card } = findEvidenceReview(root, ref);
  if (!card.choices.some(choice => choice.value === value)) throw Error('Choose Retire or Retain.');
  if (value === 'retire') {
    retireDecision(root, decision.id, card.changed, now);
    return { ok: true, message: 'Retired the card without answering the original action.' };
  }
  append(root, { id: decision.id, retainedEvidence: true });
  return { ok: true, message: 'Kept the original action open as handed off.' };
}

/** When Hobkin last filed a decision of this kind, answered or not. A quiet between them that lives here survives a restart. */
export function lastFiledAt(root, kind) {
  const times = readAll(root).filter(({ answerTo }) => answerTo?.kind === kind).map(({ at }) => Date.parse(at)).filter(Number.isFinite);
  return times.length ? Math.max(...times) : -Infinity;
}

/**
 * What the user answered since `since`. Hobkin closes a question itself once it no longer holds, and that is no answer of theirs. Only the
 * user's own answer goes on record as `decision_answered`, which is also how the day's wins count them, and events go back six months.
 */
export function answeredByUser(root, since = 0, preloadedEvents = null) {
  const events = Array.isArray(preloadedEvents) ? preloadedEvents : readEvents(root, { since });
  const answeredIds = new Set(events
    .filter(({ type }) => type === 'decision_answered')
    .map(({ id }) => id));

  return readAll(root).filter(({ id, answer }) => answer !== undefined && answeredIds.has(id));
}

function fileRecord(root, { key = null, from, question, tldr, choices, answerTo = null, recommended = null, why = null, changed = null, links = [], reports = [], shown = false, workContext, private: isPrivate = false, ...card }, now) {
  assertDecision({ question, choices, recommended, ...card }, now);
  if (isGenericRebasePrompt({ question, tldr, choices, key, kind: card.kind })) return suppressedRebase();
  if (card.learn && !ruleCouldAnswer({ ...card, answerTo, from })) {
    throw Error('`learn` needs a question a rule could answer again: from a routine or another session, one that can be undone, and not about sending, spending, deleting, the user\'s time, health, money or law.');
  }
  const known = key && openDecisions(root).find(decision => decision.key === key);
  const id = known?.id ?? randomUUID();
  const askedChoices = choices.map(shortChoice);
  append(root, {
    id,
    key,
    from,
    question: question.trim().slice(0, LONGEST_QUESTION),
    tldr: tldrFrom({ tldr, question }),
    choices: card.learn ? [...askedChoices, alwaysChoice(card.rule)] : askedChoices,
    answerTo,
    recommended,
    why: shortReason(why),
    changed: shortReason(changed),
    ...cardFields(card),
    ...(links.length || known?.links ? { links: links.map(shortLink) } : {}),
    ...(reports.length || known?.reports ? { reports: [...new Set([...(known?.reports ?? []), ...reports])] } : {}),
    ...(workContext ? { workContext } : {}),
    ...(isPrivate === true || known?.private === true ? { private: true } : {}),
    at: known?.at ?? new Date(now).toISOString(),
    shown: known?.shown ?? shown,
  });
  if (!known) recordEvent(root, 'decision_filed', { id, source: answerTo?.kind, ...topicsOf({ ...card, key, answerTo, from }) }, now);
  return { id };
}

/**
 * Nothing waits for the answer: the asker carries on, and the answer reaches it later. A `key` keeps one open question from becoming several.
 * A question has no links and always gets its moment on screen, whatever the asker sends.
 */
export const fileDecision = (root, { links, shown, ...decision }, now = Date.now()) => fileRecord(root, decision, now);

/** It has had its moment on screen, so from here it only waits in the tab. */
export const markShown = (root, id) => append(root, { id, shown: true });

// The card's own rule says what its pick would do from now on, so any other choice is said back from its label.
function ruleSaid({ kind, rule, recommended, from }, answer, label) {
  if (rule && answer === recommended) return rule;
  return `From now on, questions of the kind ${kind} from ${from} take "${label}" without asking.`;
}

/** Keeps the user's answer as a standing rule for later cases of the card's kind from the same asker. */
function keepAsRule(root, decision, answer, now) {
  const label = decision.choices.find(choice => choice.value === answer)?.label ?? answer;
  saveStandingRule(root, {
    kind: 'answer',
    match: { kind: decision.kind, asker: ruleAsker(decision) },
    then: { answer, label },
    said: ruleSaid(decision, answer, label),
  }, now);
}

/**
 * An answer in the user's own words is `typed`, and `typed` keeps the words. One the card took at its deadline is `byDefault`. Only a choice
 * the user saw as a rule keeps one: a learn card's `always`, which answers with its pick, or the choice `hobkin decisions always` marked.
 * Taking the pick alone keeps none, and a default is never the user's yes.
 */
export function answerDecision(root, id, answer, now = Date.now(), { typed, byDefault = false } = {}) {
  const decision = typed || byDefault ? null : readAll(root).find(entry => entry.id === id);
  const tookAlways = Boolean(decision?.learn) && answer === ALWAYS;
  const chosen = tookAlways ? decision.recommended : answer;
  const keepsRule = (tookAlways || decision?.always === answer) && ruleCouldAnswer(decision);
  append(root, {
    id,
    answer: chosen,
    ...(typed ? { typed } : {}),
    ...(byDefault ? { byDefault } : {}),
    answeredAt: new Date(now).toISOString(),
  });
  if (keepsRule) keepAsRule(root, decision, chosen, now);
}

/**
 * `hobkin decisions always <id> [value]`: the user said to always do this, their pick or the card's. It marks the card, and the answer that
 * follows with that choice keeps the rule. A card no rule could answer again is refused. Gives the arguments that answer it.
 */
export function markAlways(root, [id, value] = []) {
  if (!id) throw Error('Say `hobkin decisions always <id>`, with a value after it to always take another choice than its pick.');
  const decision = findOpenDecision(root, id);
  const choice = value ?? decision.recommended;
  if (!decision.kind) throw Error('This card has no kind, so no rule could match it again. Answer it with `hobkin decisions answer <id> <value>`.');
  if (!ruleCouldAnswer(decision)) {
    throw Error('This card comes from a work run, cannot be undone, or is about sending, spending, deleting, the user\'s time, health, money or law, so no rule could answer it again. Answer it with `hobkin decisions answer <id> <value>`.');
  }
  if (!decision.choices.some(entry => entry.value === choice)) throw Error(`Say which choice to always take: ${decision.choices.map(entry => entry.value).join(', ')}.`);
  append(root, { id, always: choice });
  return ['answer', id, choice];
}

/** Every recorded decision (open and answered), frozen from the versioned log cache. */
export const readAllDecisions = root => readAll(root);

/** The newest answer matching `predicate`, from the user or from evidence, however old. */
export function latestAnswerMatching(root, predicate) {
  let best = null;
  for (const decision of readAll(root)) {
    if (!decision.answeredAt || !predicate(decision)) continue;
    if (!best || decision.answeredAt.localeCompare(best.answeredAt) >= 0) best = decision;
  }
  return best;
}

/** The newest answer under a key, from the user or from evidence, however old. */
export const latestAnswer = (root, key) => latestAnswerMatching(root, decision => decision.key === key);

/** Single-pass map of the newest answer for every key starting with `prefix`. */
export function latestAnswersByPrefix(root, prefix) {
  const bestByKey = new Map();
  for (const decision of readAll(root)) {
    if (!decision.answeredAt || typeof decision.key !== 'string' || !decision.key.startsWith(prefix)) continue;
    const prev = bestByKey.get(decision.key);
    if (!prev || decision.answeredAt.localeCompare(prev.answeredAt) >= 0) bestByKey.set(decision.key, decision);
  }
  return bestByKey;
}

/** Report calls explicitly represented by actions, open or settled. Unknown answers do not settle a call. */
export const actionReportIds = root => new Set(readAll(root)
  .filter(item => isActionItem(item) && (item.answer === undefined || ['done', 'drop'].includes(item.answer)))
  .flatMap(item => item.reports ?? []));

function assertReports(reports) {
  if (!Array.isArray(reports) || reports.length > 32 || reports.some(id => typeof id !== 'string' || !id.trim() || id.length > 256 || /[\x00-\x1f\x7f]/.test(id))) {
    throw Error('`reports` is up to 32 nonempty report IDs.');
  }
}

function linkReports(root, id, reports, evidence, now) {
  assertReports(reports);
  if (!reports.length || typeof evidence !== 'string' || !evidence.trim()) throw Error('Linking reports needs IDs and evidence that their call is this action.');
  const item = readAll(root).find(item => item.id === id && isActionItem(item));
  if (!item) throw Error('No action item has that ID.');
  append(root, {
    id,
    reports: [...new Set([...(item.reports ?? []), ...reports])],
    linkedAt: new Date(now).toISOString(),
    linkEvidence: shortReason(evidence),
  });
  return { ok: true, id, message: 'Linked report calls; the action and its answer are unchanged.' };
}

/** What the user can do with something a routine found for them to do. With Hobkin, it leaves Action Items and stays open until the main agent closes it. */
export const ACTION_CHOICES = [
  { value: 'done', label: 'Done' },
  { value: 'hobkin', label: 'Do it with Hobkin' },
  { value: 'drop', label: 'Not doing it' },
];
const ACTION_KINDS = ['action', 'routines'];
export const isActionItem = ({ answerTo }) => ACTION_KINDS.includes(answerTo?.kind);

function assertLinks(links) {
  const fits = Array.isArray(links) && links.length <= MOST_LINKS;
  if (!fits || links.some(link => !webAddress(link?.url))) throw Error(`Links are up to ${MOST_LINKS} web addresses, each with a url and a label.`);
}

/** A decision with something to do in it. It never takes the screen: it waits in Action Items, and the card counts it. */
export function fileActionItem(root, { title, detail, choices = ACTION_CHOICES, links = [], ...item }, now = Date.now()) {
  if (typeof title !== 'string' || !title.trim()) throw Error('An action item needs a title.');
  if ([detail, item.why].some(text => text != null && typeof text !== 'string')) throw Error('`detail` and `why` are text.');
  assertLinks(links);
  return fileRecord(root, { ...item, tldr: title, question: detail?.trim() ? detail : title, choices, links, shown: true }, now);
}

/** Evidence settles it the way the user's word does, and what showed it is kept with the answer. */
export function settleDecision(root, id, evidence, now = Date.now()) {
  append(root, { id, answer: 'done', evidence: shortReason(evidence), answeredAt: new Date(now).toISOString() });
}

/** Close the questions, not their Work items. Never dispatch a choice or grant approval. */
export function settleWorkQuestions(root, project, ids, now = Date.now()) {
  const hidden = new Set(readDismissedActionIds(root));
  const eligible = new Set(waitingDecisions(root)
    .filter(({ id, answerTo }) => answerTo?.kind === 'work' && answerTo.slug === project && answerTo.item && !hidden.has(id))
    .map(({ id }) => id));
  const targets = [...new Set(ids)];
  if (!project || !targets.length || targets.some(id => !eligible.has(id))) {
    throw Error('Every ID must be a visible Work question for the selected project. Nothing changed.');
  }
  const answeredAt = new Date(now).toISOString();
  const evidence = 'Marked done at user request. No Work action was selected or approved.';
  appendMany(root, targets.map(id => ({ id, answer: 'done', answeredAt, evidence })));
}

/** An obsolete offer stays in history without inventing a choice on the user's behalf. */
export function retireDecision(root, id, evidence, now = Date.now()) {
  if (openDecisions(root).some(decision => decision.id === id)) append(root, { id, retiredAt: new Date(now).toISOString(), evidence: shortReason(evidence) });
}

/** The main agent is helping with it, so it stays open and says since when. */
export const handDecision = (root, id, now = Date.now()) => append(root, { id, handedAt: new Date(now).toISOString() });

/** The original approval and its answer, for work handed on after the decision closes. */
export const recordedDecision = (root, id) => readAll(root).find(entry => entry.id === id);

/** One open decision, or a clear refusal: an answer from a stale screen must not reach the wrong question. */
export function findOpenDecision(root, id) {
  const decision = openDecisions(root).find(entry => entry.id === id);
  if (!decision) throw Error('That decision was already answered.');
  return decision;
}

export function findDecision(root, id, value, { actionItem = false } = {}) {
  const decision = actionItem ? findActionDecision(root, id) : findOpenDecision(root, id);
  const choice = decision.choices.find(entry => entry.value === value);
  if (!choice) throw Error(`That is not one of its choices: ${decision.choices.map(entry => entry.value).join(', ')}.`);
  return { decision, choice };
}

// A row's `kind` says who asked, so the card's own class goes by `class` there. A field the card does not have is left out.
function rowCard(card) {
  const { kind, ...fields } = cardFields(card);
  return Object.fromEntries(Object.entries({ ...fields, class: kind }).filter(([, value]) => value !== null));
}

/** A decision as the main agent reads it, to tell the user about and to answer: who asked, what, each choice by its value, and its card fields. */
export const decisionRow = ({ id, from, answerTo, at, question, choices = [], recommended = null, why = null, ...card }) => ({
  id,
  from: from ?? 'hobkin',
  kind: answerTo?.kind ?? null,
  at: at ?? null,
  question,
  choices: choices.map(({ value, label }) => ({ value, label })),
  recommended: recommended ?? null,
  why: why ?? null,
  ...rowCard(card),
});

const whereTo = ([kind, ...names], from) => {
  const session = from?.trim().slice(0, LONGEST_FROM);
  if (session && !kind) return { from: session, answerTo: { kind: 'outside' } };
  if (kind === 'routine' && names[0]) return { from: `Routine ${names[0]}`, answerTo: { kind, id: names[0] } };
  if (kind === 'work' && names[0] && names[1]) return { from: `Work mode, ${names[0]}`, answerTo: { kind, slug: names[0], item: names[1] } };
  throw Error('Say who is asking: routine <id>, work <project> <item>, or --from <name>.');
};

const keyOf = question => createHash('sha256').update(question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).digest('hex').slice(0, 16);

const putOffKey = (question, source) => source ? `chat:${source}:${keyOf(question)}` : `chat:${keyOf(question)}`;

/**
 * A question the main agent asked that the user put off, or left until its time on screen ran out. It waits in Action Items with its words and
 * choices, and never takes the screen again. Their answer there goes to the main agent in Chat. The same words put off twice are one item.
 */
export const filePutOff = (root, { question, choices, source }, now = Date.now()) =>
  fileRecord(root, { key: putOffKey(question, source), from: 'hobkin', question, choices, answerTo: { kind: 'chat', ...(source ? { source } : {}) }, shown: true }, now);

/** Asked again and answered when it was, the one waiting in Action Items is answered too, so it does not wait there as well. */
export function answerPutOff(root, question, { value, typed, source }, now = Date.now()) {
  const key = putOffKey(question, source);
  const waiting = openDecisions(root).find(decision => decision.key === key);
  if (waiting) answerDecision(root, waiting.id, typed ? 'typed' : value, now, { typed });
}

// A No or Keep settles this routine's question. Other answers expire; never revive an older
// refusal after a newer choice. Neither automatic defaults nor evidence speak for the user.
function recalledAnswer(root, key, now) {
  const latest = latestAnswerMatching(root, item => item.key === key && !item.byDefault && !item.evidence);
  if (!latest || latest.answer === 'no' || latest.answer === 'keep') return latest;
  return now - Date.parse(latest.answeredAt) < REMEMBERED_MS ? latest : null;
}

/** What a standing rule answers, with when the user set it and the words it was said back in, so the run can say why it did not ask. */
function ruleAnswer({ id, then, said, savedAt }) {
  const label = then.label ?? then.answer;
  return {
    ok: true,
    answer: then.answer,
    label,
    rule: { id, said, savedAt },
    message: `The user set a standing rule on ${savedAt.slice(0, 10)}: ${said} Nothing was filed, so carry on with ${label}. If something changed, file it again with \`changed\` saying what.`,
  };
}

function earlierAnswer({ answer, typed, answeredAt, choices }) {
  const label = typed ?? choices.find(choice => choice.value === answer)?.label ?? answer;
  return {
    ok: true,
    answer,
    label,
    answeredAt,
    message: `The user answered this on ${answeredAt.slice(0, 10)}: ${label}. Nothing was filed. This is not new permission. Only ask about a materially different decision, with \`changed\` saying what is new.`,
  };
}

/**
 * `hobkin decide`, for a run in another process. The question comes as JSON on stdin, and the run carries on as soon as this returns. A routine gets back what was
 * already answered. Work runs never do, because their one use of this is deleting what git cannot restore. Another session names itself with `--from`, and its
 * answer goes to Hobkin's main agent, because that session may be gone by then. Nor do other sessions get an earlier answer: two of them, in different projects,
 * can ask the same words about different things.
 */
export async function runDecideCommand(root, args, input, now = Date.now(), from = null) {
  let text = '';
  for await (const chunk of input) text += chunk;
  const { key, changed, workContext: _untrustedWorkContext, ...asked } = JSON.parse(text);
  const asker = whereTo(args, from);
  assertDecision(asked, now);
  if (isGenericRebasePrompt({ ...asked, key })) return suppressedRebase();
  const outside = asker.answerTo.kind === 'outside';
  // Another session's key stays apart from Hobkin's own, so it can never reach one of Hobkin's questions.
  const scope = outside ? ['outside'] : args;
  const scopedKey = [...scope, key || keyOf(asked.question)].join(':');
  const recalls = asker.answerTo.kind === 'routine' && !changed?.trim();
  const earlier = recalls ? recalledAnswer(root, scopedKey, now) : null;
  if (earlier) {
    recordEvent(root, 'decision_recalled', { routine: asker.answerTo.id }, now);
    return earlierAnswer(earlier);
  }
  // Then what the user settled for good, for this routine's questions of this kind. Like the recall, it answers only a routine: a work run
  // deletes with it, and two sessions can mean different things by one kind, so they read `hobkin decisions rules` themselves.
  const rule = recalls ? findAnswerRule(root, { ...asked, asker: ruleAsker(asker) }) : null;
  if (rule) {
    recordEvent(root, 'decision_recalled', { routine: asker.answerTo.id, by: 'rule' }, now);
    return ruleAnswer(rule);
  }
  const filed = fileDecision(root, { ...asked, ...asker, key: scopedKey, changed }, now);
  if (filed.suppressed) return filed;
  const { id } = filed;
  const message = outside
    ? 'Filed in Hobkin\'s Action Items. The user answers it there, and Hobkin\'s main agent hears the answer, not this session, so carry on without it.'
    : 'Filed in Action Items. Carry on: the answer reaches you later.';
  return { ok: true, id, message };
}

// The askers of `hobkin decide` whose cards can take their pick at a deadline. Hobkin's own questions carry their choices out in answer.mjs.
// Another session's card waits for the user, because only that session says it can be undone, and Hobkin cannot check what it would do.
const DEFAULT_ASKERS = ['routine', 'work'];

// A card of a guarded kind (`outward.mjs`) waits for the user too, whatever its asker says of undoing it.
const isDueAt = now => ({ reversible, recommended, deadline, answerTo, kind }) => {
  if (reversible !== true || !recommended) return false;
  if (!DEFAULT_ASKERS.includes(answerTo?.kind) || isGuardedKind(kind)) return false;
  return Date.parse(deadline) <= now;
};

/**
 * The asker hears the pick the way it hears an answer (`carryOutAnswer` in answer.mjs), in words that say nobody gave it. The module that
 * reaches work mode imports this one, so it loads here, when a default is due.
 */
async function tellDefault(root, { question, answerTo }, label) {
  const said = `The user was asked: ${question} Nobody answered by its deadline, so it took the recommended choice: ${label}`;
  if (answerTo.kind === 'routine') (await import('./checks.mjs')).noteForCheck(root, answerTo.id, said);
  if (answerTo.kind === 'work') (await import('./work/controls.mjs')).askAgent(root, answerTo.slug, answerTo.item, said, { answering: true });
}

/**
 * Each reversible card past its deadline takes its pick, settled by default and on record as `decision_defaulted`, never as the user's answer.
 * A card whose asker cannot hear it stays open for the next tick. It never throws, so it cannot stop the host's tick. Gives the ids it settled.
 */
export async function tickDecisionDefaults(root, now = Date.now()) {
  const settled = [];
  let due = [];
  try {
    due = waitingDecisions(root).filter(isDueAt(now));
  } catch {
    return settled;
  }
  for (const decision of due) {
    try {
      const { id, recommended, choices, answerTo, at } = decision;
      const label = choices.find(choice => choice.value === recommended)?.label ?? recommended;
      await tellDefault(root, decision, label);
      answerDecision(root, id, recommended, now, { byDefault: true });
      recordEvent(root, 'decision_defaulted', { id, source: answerTo.kind, ms: now - Date.parse(at) }, now);
      settled.push(id);
    } catch {
      // Its asker is gone or cannot take it now, so it waits, as an answer that cannot reach its asker does.
    }
  }
  return settled;
}

const filedBy = ([kind, id]) => {
  if (kind === 'routine' && id) return { from: `Routine ${id}`, answerTo: { kind: 'action', id } };
  throw Error('Say which routine is filing it, routine <id>, or which item is done, done <item id>.');
};

function assertEvidence(done) {
  if (typeof done !== 'string' || !done.trim()) throw Error('`done` says what shows it is done.');
}

/** The main agent closes an item it was handed once the work is done, by the ID it was given. */
export function settleActionItemById(root, id, done, now = Date.now()) {
  assertEvidence(done);
  const item = openDecisions(root).find(decision => decision.id === id && isActionItem(decision));
  if (!item) return { ok: true, settled: false, message: 'No open action item has that ID, so nothing changed.' };
  settleDecision(root, id, done, now);
  recordEvent(root, 'action_settled', { id, by: 'main' }, now);
  return { ok: true, settled: true, id, message: 'Closed in Action Items, with what showed it done.' };
}

const settleById = (root, id, done, now) => {
  const { settled: _settled, ...result } = settleActionItemById(root, id, done, now);
  return result;
};

const dayOf = ({ answeredAt }) => answeredAt.slice(0, 10);

function readItem(text) {
  try {
    const item = JSON.parse(text);
    if (item && typeof item === 'object' && !Array.isArray(item)) return item;
  } catch {
    // Said below, the same way for every shape that is not one item.
  }
  throw Error('hobkin action reads one JSON object on stdin.');
}

/** Time passing is not evidence that a completed action needs doing again. */
function standingAnswer(earlier, changed) {
  if (earlier?.answer === 'drop') {
    return { ok: true, answer: 'drop', message: `The user said on ${dayOf(earlier)} that they are not doing this. Nothing was filed, and it will not be filed again.` };
  }
  if (earlier?.answer !== 'done' || changed?.trim()) return null;
  return { ok: true, answer: 'done', message: `This was done on ${dayOf(earlier)}. Nothing was filed. If you see it is not done, file it again with \`changed\` saying what shows that.` };
}

/**
 * `hobkin action`, for a routine in another process. The item comes as JSON on stdin and the routine carries on as soon as this returns. A `key` keeps one item
 * from becoming several, and `done` with what shows it closes the open one. `done <item id>` is the main agent closing one it was handed.
 */
export async function runActionCommand(root, args, input, now = Date.now()) {
  let text = '';
  for await (const chunk of input) text += chunk;
  const { key, caseKey, done, changed, title, detail, why, links, reports = [], evidence } = readItem(text);
  if (caseKey !== undefined && (typeof caseKey !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,255}$/.test(caseKey))) {
    throw Error('`caseKey` is a stable nonempty case-step identity, up to 256 plain characters.');
  }
  assertReports(reports);
  if (args[0] === 'annotate' && args.length === 2) return annotateAction(root, args[1], evidence);
  if (args[0] === 'link' && args[1]) return linkReports(root, args[1], reports, evidence, now);
  if (args[0] === 'done' && args[1]) return settleById(root, args[1], done, now);
  const asker = filedBy(args);
  if (!key && !caseKey && typeof title !== 'string') throw Error('An action item needs a title, or the key it was filed with.');
  const scopedKey = caseKey ? `action:case:${caseKey}` : ['action', ...args, key || keyOf(title)].join(':');
  const open = openDecisions(root).find(decision => decision.key === scopedKey);
  if (done !== undefined) {
    assertEvidence(done);
    if (!open) return { ok: true, message: 'Nothing is open under that key, so nothing changed.' };
    settleDecision(root, open.id, done, now);
    recordEvent(root, 'action_settled', { id: open.id, routine: asker.answerTo.id }, now);
    return { ok: true, id: open.id, message: 'Closed in Action Items, with what showed it done.' };
  }
  if (isGenericRebasePrompt({ title, detail, key: scopedKey })) return suppressedRebase();
  const earlier = open ? null : latestAnswer(root, scopedKey);
  const standing = standingAnswer(earlier, changed);
  if (standing) {
    if (reports.length) linkReports(root, earlier.id, reports, 'Same explicit action identity; its recorded answer still stands.', now);
    recordEvent(root, 'decision_recalled', { routine: asker.answerTo.id }, now);
    return { ...standing, id: earlier.id };
  }
  const filed = fileActionItem(root, { title, detail, why, links, reports, ...asker, key: scopedKey, changed }, now);
  if (filed.suppressed) return filed;
  const { id } = filed;
  return { ok: true, id, message: open ? 'Updated in Action Items.' : 'Filed in Action Items. Carry on: the user does it from there, and the answer reaches you later.' };
}
