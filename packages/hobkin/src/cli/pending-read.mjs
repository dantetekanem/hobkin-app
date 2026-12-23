import { readDismissedActionIds, readRestorableDismissedActionIds, recordActionDismissals, recordActionRestorations } from './action-dismissal.mjs';
import { learningEnabled } from './config.mjs';
import { actionDecisions, isActionItem, openDecisions, ruleCouldAnswer } from './decisions.mjs';
import { proposalQuestion } from './learning/lessons.mjs';
import { learningState } from './learning/store.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { pendingCard, waitingRows } from './pending.mjs';
import { nameOf } from './work/names.mjs';
import { workActionContext } from './work/action-context.mjs';
import { readUnmerged } from './work/unmerged.mjs';
import { oneRead } from './work/one-read.mjs';
import { attentionView, pullRequestRows, readyItems } from './work/reads.mjs';
import { readItems, readLaunches, readProject, readProjects } from './work/store.mjs';
import { readHeld } from './desk-queue.mjs';

// The watch closes a launch the moment it goes wrong, so what ends the trouble for the user is the fix it filed.
const FIX_OVER = ['merged', 'done', 'dropped', 'declined'];

function launchesOf(root, project) {
  const { slug } = project;
  const launches = readLaunches(root, slug);
  if (!launches.length) return [];
  const fixedItems = new Set();
  for (const { causedBy, state } of readItems(root, slug)) {
    if (causedBy && FIX_OVER.includes(state)) fixedItems.add(causedBy);
  }
  const projectName = nameOf(project);
  return launches.map(launch => ({
    ...launch,
    slug,
    project: projectName,
    fixed: fixedItems.has(launch.item),
  }));
}

const launchesIn = root => readProjects(root).flatMap(project => launchesOf(root, project));

// Learning's proposals wait behind its switch.
const proposalsIn = root => (learningEnabled(root) ? learningState(root).proposals : [])
  .map(proposal => ({ ...proposal, question: proposalQuestion(proposal) }));

// An open PR speaks for its branch, so a branch row that has one is left to the PR.
function readyAndPulls(root) {
  const pulls = pullRequestRows(root);
  const published = new Set(pulls.map(({ slug, branch }) => `${slug}:${branch}`));
  return [...pulls, ...readyItems(root, Infinity).filter(({ slug, branch }) => !published.has(`${slug}:${branch}`))];
}

// The desktop Action Items list includes filed decisions and offers with multiple choices.
// Native pending also includes Work rows such as finished branches and single-step follow-ups.
const projectOfferId = row => row.kind === 'proposal' && row.slug ? `project:${row.slug}:${row.offeredAt ?? ''}` : null;
const learningOfferId = row => /^[0-9a-f]{6}$/.test(row.id) ? `learning:${row.id}:${row.at ?? ''}` : null;

function cardSources(root, hidden) {
  return {
    attention: attentionView(root).filter(row => !hidden.has(projectOfferId(row))),
    proposals: proposalsIn(root).filter(row => !hidden.has(learningOfferId(row))),
  };
}

function waitingInputs(root, now, hidden = new Set(readDismissedActionIds(root))) {
  return { ...cardSources(root, hidden), ready: readyAndPulls(root), launches: launchesIn(root), now };
}

function pendingInputs(root, now) {
  const hidden = new Set(readDismissedActionIds(root));
  return {
    ...waitingInputs(root, now, hidden),
    decisions: openDecisions(root).filter(({ id }) => !hidden.has(id)),
    // What the desk holds for the next digest (075 S4), so nothing it held is out of sight.
    held: readHeld(root),
  };
}

/** Native pending retains the broader Work queue but omits the same dismissed cards. */
export const readPending = (requestedRoot, { now = Date.now() } = {}) => pendingCard(oneRead(() => pendingInputs(resolveDataRoot(requestedRoot), now)));

/** Both the pending card and waiting rows from a single shared Work/decisions read pass. */
export function readPendingAndWaiting(requestedRoot, { now = Date.now() } = {}) {
  const inputs = oneRead(() => pendingInputs(resolveDataRoot(requestedRoot), now));
  return { waiting: pendingCard(inputs), rows: waitingRows(inputs) };
}

const visibleDecisions = (root, hidden) => actionDecisions(root).filter(({ id }) => !hidden.has(id));

export function readActionDecisions(requestedRoot) {
  const root = resolveDataRoot(requestedRoot);
  return oneRead(() => {
    let unmergedProjects = null;
    const itemsBySlug = new Map();
    const itemMapOf = slug => {
      let byId = itemsBySlug.get(slug);
      if (!byId) {
        byId = new Map();
        for (const item of readItems(root, slug)) {
          if (!byId.has(item.id)) byId.set(item.id, item);
        }
        itemsBySlug.set(slug, byId);
      }
      return byId;
    };
    return visibleDecisions(root, new Set(readDismissedActionIds(root))).map(decision => {
      if (decision.workContext) return decision;
      // Old Work cards have explicit identities. Read only that persisted item, not the currently checked-out branch.
      const to = decision.answerTo;
      const reference = to?.kind === 'action' ? to.risk ?? (to.yolo ? { slug: to.yolo } : null) : to?.kind === 'work' ? to : null;
      if (!reference?.slug) return decision;
      const project = readProject(root, reference.slug);
      const item = project && reference.item ? itemMapOf(project.slug).get(reference.item) : undefined;
      // If a new reviewed revision is recorded for this item, an old review's branch/PR cannot be inferred from it.
      const current = reference.head && item?.reviewedRisk?.head && item.reviewedRisk.head !== reference.head ? undefined : item;
      unmergedProjects ??= readUnmerged(root).projects;
      const workContext = workActionContext(project ?? { slug: reference.slug }, current, unmergedProjects[reference.slug]?.open);
      return { ...decision, workContext };
    });
  });
}

/** The dashboard's generated waiting rows, including Work rows that aren't desktop Action Items. */
export function readWaiting(requestedRoot, { now = Date.now() } = {}) {
  const root = resolveDataRoot(requestedRoot);
  return waitingRows(oneRead(() => waitingInputs(root, now)));
}

const PROJECT_CHOICES = [
  { value: 'take', label: 'Add to Work mode' },
  { value: 'skip', label: 'Skip project' },
];

const learningChoices = scope => [
  { value: 'yes', label: 'Yes, plan it' },
  { value: 'later', label: 'Remind me later' },
  { value: 'no', label: scope?.startsWith('work.') ? 'No, never again for this repo' : 'Let it continue, don’t ask me again' },
];

function listedDecision(decision) {
  return {
    id: decision.id,
    group: isActionItem(decision) ? 'to_do' : 'question',
    title: decision.tldr,
    from: decision.from ?? 'hobkin',
    question: decision.question,
    choices: (decision.choices ?? []).map(({ value, label }) => ({ value, label })),
    recommended: decision.recommended ?? null,
    why: decision.why ?? null,
    at: decision.at ?? null,
    answerKind: decision.answerTo?.kind ?? null,
    ...(decision.answerTo?.kind === 'work' ? { project: decision.answerTo.slug } : {}),
    takesWords: !decision.evidenceReview,
    canAlways: !decision.evidenceReview && ruleCouldAnswer(decision),
    ...(decision.links?.length ? { links: decision.links } : {}),
    ...(decision.changed ? { changed: decision.changed } : {}),
  };
}

function listedProjectOffer(row, id) {
  return {
    id,
    group: 'project',
    title: row.title,
    from: 'Work mode',
    question: row.summary || row.title,
    choices: PROJECT_CHOICES.map(choice => ({ ...choice })),
    recommended: null,
    why: null,
    at: row.offeredAt ?? null,
    answerKind: 'project',
    takesWords: false,
    canAlways: false,
  };
}

function listedLearningOffer(row, id) {
  return {
    id,
    group: 'learning',
    title: row.question,
    from: 'Learning',
    question: row.question,
    choices: learningChoices(row.scope),
    recommended: null,
    why: null,
    at: row.at ?? null,
    answerKind: 'learning',
    takesWords: false,
    canAlways: false,
  };
}

function collectActionItems(root, includeId) {
  const items = actionDecisions(root).filter(({ id }) => includeId(id)).map(listedDecision);
  for (const row of attentionView(root)) {
    const id = projectOfferId(row);
    if (id && includeId(id)) items.push(listedProjectOffer(row, id));
  }
  for (const row of proposalsIn(root)) {
    const id = learningOfferId(row);
    if (id && includeId(id)) items.push(listedLearningOffer(row, id));
  }
  return items;
}

export function listActionItems(requestedRoot, { includeDismissed = false } = {}) {
  const root = resolveDataRoot(requestedRoot);
  return oneRead(() => {
    const hidden = new Set(readDismissedActionIds(root));
    if (!includeDismissed) {
      const items = collectActionItems(root, id => !hidden.has(id));
      return { items, total: items.length };
    }
    const restorable = new Set(readRestorableDismissedActionIds(root));
    if (!restorable.size) {
      const items = collectActionItems(root, id => !hidden.has(id));
      return { items, total: items.length, dismissed: [] };
    }
    const items = [];
    const dismissed = [];
    const push = (id, make) => {
      const isVisible = !hidden.has(id);
      const isDismissed = restorable.has(id);
      if (!isVisible && !isDismissed) return;
      const entry = make();
      if (isVisible) items.push(entry);
      if (isDismissed) dismissed.push(isVisible ? { ...entry } : entry);
    };
    for (const decision of actionDecisions(root)) {
      push(decision.id, () => listedDecision(decision));
    }
    for (const row of attentionView(root)) {
      const id = projectOfferId(row);
      if (id) push(id, () => listedProjectOffer(row, id));
    }
    for (const row of proposalsIn(root)) {
      const id = learningOfferId(row);
      if (id) push(id, () => listedLearningOffer(row, id));
    }
    return { items, total: items.length, dismissed };
  });
}

function parseActionSelector(selector) {
  const { id, ids, all } = selector ?? {};
  const validId = value => typeof value === 'string' && value.trim().length > 0;
  const exactSnapshot = Array.isArray(ids) && ids.every(validId);
  if (Object.keys(selector ?? {}).length !== 1 || !(all === true || validId(id) || exactSnapshot)) {
    throw Error('Select one Action Item ID, an exact snapshot, or explicitly select all.');
  }
  return { all: all === true, requested: new Set(ids ?? [id]) };
}

/** The host selects one ID or takes a fresh snapshot; repair scripts can supply a previously reviewed snapshot. */
export function dismissActionItems(requestedRoot, selector, { now = Date.now() } = {}) {
  const { all, requested } = parseActionSelector(selector);
  const root = resolveDataRoot(requestedRoot);
  const selected = listActionItems(root).items
    .filter(item => all || requested.has(item.id))
    .map(item => item.id);
  recordActionDismissals(root, selected, now);
  return { dismissed: selected.length, remaining: listActionItems(root).total };
}

/** Restores previously dismissed (unanswered) Action Items so they appear in Action Items again. */
export function restoreActionItems(requestedRoot, selector, { now = Date.now() } = {}) {
  const { all, requested } = parseActionSelector(selector);
  const root = resolveDataRoot(requestedRoot);
  const dismissed = listActionItems(root, { includeDismissed: true }).dismissed ?? [];
  const selected = dismissed
    .filter(item => all || requested.has(item.id))
    .map(item => item.id);
  recordActionRestorations(root, selected, now);
  return { restored: selected.length, remaining: listActionItems(root).total };
}
