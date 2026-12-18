import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { learningEnabled } from '../config.mjs';
import { readItems, readProjects } from '../work/store.mjs';
import { gatherEvidence, indexStillOpen, rejectsReport, stillOpen } from './judge.mjs';
import { conclude, proposalLine, proposalQuestion, proposing, renderLessons } from './lessons.mjs';
import { learningNote, NO_LEARNING, noteInContext } from './note.mjs';
import { appendAction, learningState, learningStateWithActions, readActions, readState, saveState } from './store.mjs';

const HOUR_MS = 3600000;
const SETTLE_EVERY_MS = HOUR_MS / 6;
const PULL_REQUEST_EVERY_MS = 6 * HOUR_MS;
const MAX_PULL_REQUESTS_A_PASS = 5;
const GH_TIMEOUT_MS = 15000;
const MAX_WAITING_PROPOSALS = 3;
// Asked later, a proposal waits this long before it comes back.
const LATER_MS = 7 * 24 * HOUR_MS;
const PULL_REQUEST = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;
const FINISHED_STATES = ['MERGED', 'CLOSED'];

const shell = promisify(execFile);
const askGitHubFor = async url => JSON.parse((await shell('gh', ['pr', 'view', url, '--json', 'state'], { timeout: GH_TIMEOUT_MS })).stdout).state;

const iso = time => new Date(time).toISOString();
const proposalId = ({ scope, conclusion, definition }) => createHash('sha256').update(`${scope}:${conclusion}:${definition ?? ''}`).digest('hex').slice(0, 6);
// Map from proposal id to when the user last asked to hear about it later.
function putOffIndex(answers) {
  const map = new Map();
  for (const answer of answers) {
    if (answer.answer !== 'later') continue;
    const at = Date.parse(answer.at);
    const prev = map.get(answer.id) ?? -Infinity;
    if (Number.isNaN(prev) || Number.isNaN(at)) map.set(answer.id, NaN);
    else if (at > prev) map.set(answer.id, at);
  }
  return map;
}

export const proposalMessage = proposal => `**Learning:** ${proposalQuestion(proposal)} Say yes for a plan, later to be asked again in a week, or ${proposal.scope?.startsWith('work.') ? 'no and this will not come up again' : '“Let it continue, don’t ask me again” to keep the routine as it is and stop this suggestion'}.`;

const proposalOrder = (left, right) => proposing.indexOf(left.kind) - proposing.indexOf(right.kind)
  || right.seen - left.seen
  || left.scope.localeCompare(right.scope);

// The store keeps a conclusion without its evidence, so nothing about a single run outlives this pass.
const keptLesson = ({ id, scope, title, code, seen, runs, days, usd, latest, conclusion }) => ({
  id,
  scope,
  title,
  code,
  seen,
  runs,
  days,
  usd,
  latest,
  conclusion,
});

/**
 * Judges what finished and keeps what it teaches. It has no way to start a model run: every verdict comes from what
 * Hobkin already recorded, and the only call out is `gh`, with a limit.
 */
export class Learner {
  post = null;

  constructor({ root, telemetry, now = Date.now, pullRequestState = askGitHubFor }) {
    Object.assign(this, { root, telemetry, now, pullRequestState });
    this.settledAt = -Infinity;
  }

  enabled() { return learningEnabled(this.root); }

  /** What has moved since the last pass, from how many runs have finished and how much telemetry there is. */
  movedAt(finished) { return `${finished}:${this.telemetry.events.length}`; }

  /** Whether `settle` would make a real pass, from how many runs have finished, so a caller need not read every run to find out. */
  due(finished) {
    const moved = this.movedAt(finished) !== this.moved;
    const aged = this.now() - this.settledAt >= SETTLE_EVERY_MS;
    return moved || aged;
  }

  /** Cheap enough for every tick. A real pass waits for something to have moved, or for evidence to have aged. */
  settle({ runs, schedules, attention = [] }) {
    if (!this.enabled()) return false;

    const now = this.now();
    const moved = this.movedAt(runs.filter(run => run.finishedAt).length);
    if (moved === this.moved && now - this.settledAt < SETTLE_EVERY_MS) return false;
    Object.assign(this, { moved, settledAt: now });

    const actions = readActions(this.root);
    const saved = readState(this.root);
    const projects = readProjects(this.root);
    const itemsBySlug = new Map();
    const itemsOf = slug => {
      let items = itemsBySlug.get(slug);
      if (!items) {
        items = readItems(this.root, slug);
        itemsBySlug.set(slug, items);
      }
      return items;
    };
    const subjects = gatherEvidence({
      runs,
      schedules,
      projects,
      attention,
      now,
      itemsOf,
      signals: { ...this.telemetry.signals(), rejected: actions.rejected },
      pullRequests: saved.pullRequests,
      clears: actions.clears,
    });
    const concluded = subjects.map(conclude);
    const openIndex = indexStillOpen(schedules, runs);
    const unanswered = subjects.map((subject, index) => {
      const open = stillOpen(subject, schedules, runs, openIndex);
      return open === subject ? concluded[index] : conclude(open);
    });
    const proposals = this.proposalsFrom(unanswered.filter(item => item.code), saved, actions);

    this.asking ??= this.askGitHub(projects, { savedPullRequests: saved.pullRequests, itemsBySlug }).finally(() => { this.asking = null; });
    this.post ??= this.nextPost(proposals, actions);

    const next = {
      judged: {
        runs: concluded.reduce((sum, item) => sum + item.runs, 0),
        scopes: concluded.filter(item => item.runs).length,
      },
      lessons: concluded.filter(item => item.code).map(keptLesson),
      proposals,
      pullRequests: saved.pullRequests,
    };
    const changed = JSON.stringify(next) !== JSON.stringify(saved);
    if (changed) saveState(this.root, next);

    return changed || Boolean(this.post);
  }

  /**
   * A no holds for good, and a no to work holds for its whole repo. A yes holds until the schedule changes, because then a new failure is a new
   * question. Later puts a question off for a week, after which it comes back to be answered.
   */
  proposalsFrom(learned, saved, { answers, covered = [] }) {
    const now = this.now();
    const nowIso = iso(now);
    const noRepos = [];
    const answersByScopeKind = new Map();
    for (const answer of answers) {
      if (answer.answer === 'no' && answer.repo) {
        noRepos.push(`${answer.repo}.`);
        continue;
      }
      const key = `${answer.scope}\0${answer.kind}`;
      let list = answersByScopeKind.get(key);
      if (!list) answersByScopeKind.set(key, list = []);
      list.push(answer);
    }
    const holdsAnswer = (answer, definition) => {
      if (answer.answer === 'later') return now < Date.parse(answer.at) + LATER_MS;
      return answer.answer === 'no' || answer.definition === definition;
    };
    const answered = ({ scope, conclusion, definition }) => {
      for (const prefix of noRepos) if (scope.startsWith(prefix)) return true;
      const list = answersByScopeKind.get(`${scope}\0${conclusion}`);
      return list ? list.some(answer => holdsAnswer(answer, definition)) : false;
    };
    const savedById = new Map();
    for (const item of saved.proposals) if (!savedById.has(item.id)) savedById.set(item.id, item.at);
    const putOffById = putOffIndex(answers);
    const coveredIds = new Set(covered.map(({ id }) => id));
    // Back from a later, a proposal is raised anew, so the later stops hiding it.
    const raisedAt = id => {
      const known = savedById.get(id);
      const putOff = putOffById.get(id) ?? -Infinity;
      return known && Date.parse(known) > putOff ? known : nowIso;
    };

    return learned
      .filter(item => proposing.includes(item.conclusion) && !answered(item))
      .map(item => {
        const id = proposalId(item);
        return { ...keptLesson(item), id, kind: item.conclusion, definition: item.definition, at: raisedAt(id) };
      })
      .filter(proposal => !coveredIds.has(proposal.id))
      .toSorted(proposalOrder);
  }

  /**
   * One a day and a few at a time, because a backlog of history must not arrive as a wall of questions. One back from a later is asked
   * again, under a new notice so Chat does not take it for the first one.
   */
  nextPost(proposals, { posted, answers }) {
    if (!proposals.length) return null;
    const now = this.now();
    const today = new Date(now).toDateString();
    const latestPostedAt = new Map();
    for (const post of posted) {
      if (new Date(post.at).toDateString() === today) return null;
      const at = Date.parse(post.at);
      const prev = latestPostedAt.get(post.id) ?? -Infinity;
      if (at > prev) latestPostedAt.set(post.id, at);
    }
    const putOffById = putOffIndex(answers);
    let next = null;
    let waiting = 0;
    for (const proposal of proposals) {
      const putOff = putOffById.get(proposal.id) ?? -Infinity;
      const postAt = latestPostedAt.get(proposal.id);
      const isTold = postAt !== undefined && postAt > putOff;
      if (isTold) {
        waiting += 1;
        if (waiting >= MAX_WAITING_PROPOSALS) return null;
      } else if (!next) {
        next = proposal;
      }
    }
    if (!next) return null;

    const again = (putOffById.get(next.id) ?? -Infinity) > -Infinity;
    const id = again ? `notice:learning:${next.id}:${now}` : `notice:learning:${next.id}`;
    return { proposal: next.id, id, role: 'assistant', content: proposalMessage(next), at: iso(now) };
  }

  /** A proposal counts as told only once Chat has it, so a close in between cannot lose it. One that cannot be marked waits. */
  takePost() {
    if (!this.post) return null;
    const { proposal, ...post } = this.post;
    // Another surface can answer or retire the proposal after Chat prepared its notice.
    if (!learningState(this.root).proposals.some(({ id }) => id === proposal)) {
      this.post = null;
      return null;
    }
    try {
      appendAction(this.root, { type: 'posted', id: proposal, at: post.at });
    } catch {
      return null;
    }
    this.post = null;
    return post;
  }

  /** Asks only about PRs still open, a few at a time. Without `gh` it simply never hears, and judges nothing from that. */
  async askGitHub(projects, { savedPullRequests = null, itemsBySlug = null } = {}) {
    try {
      const now = this.now();
      const known = { ...(savedPullRequests ?? readState(this.root).pullRequests) };
      const urls = projects.filter(({ state }) => state === 'chosen')
        .flatMap(({ slug }) => itemsBySlug?.get(slug) ?? readItems(this.root, slug))
        .filter(({ state, pr }) => state === 'pr' && PULL_REQUEST.test(pr ?? ''))
        .map(({ pr }) => pr)
        .filter(url => !FINISHED_STATES.includes(known[url]?.state) && now - (known[url]?.checkedAt ?? -Infinity) >= PULL_REQUEST_EVERY_MS)
        .slice(0, MAX_PULL_REQUESTS_A_PASS);
      for (const url of urls) {
        if (!this.enabled()) break;
        known[url] = { ...known[url], checkedAt: now };
        known[url].state = await this.pullRequestState(url).catch(() => known[url].state);
      }
      if (!urls.length) return;
      saveState(this.root, { ...readState(this.root), pullRequests: known });
      this.moved = null;
    } catch {
      // A question GitHub cannot answer judges nothing.
    }
  }

  /** Only the outcome is kept. The reply itself goes nowhere. */
  noteReply(id, text) {
    try {
      if (this.enabled() && rejectsReport(text)) appendAction(this.root, { type: 'reply', id, at: iso(this.now()) });
    } catch {
      // An unread reply counts for nothing, so a problem here cannot reach the conversation.
    }
  }

  // Chat holds the evidence, so the agent gets only what lets it record an answer. Those few lines always fit, and lessons share what is left.
  currentNote() {
    if (!this.enabled()) return '';
    const { state: { lessons, proposals }, actions } = learningStateWithActions(this.root);
    const told = new Set(actions.posted.map(({ id }) => id));
    const waiting = proposals.filter(({ id }) => told.has(id)).slice(0, MAX_WAITING_PROPOSALS).map(proposalLine);
    const lines = renderLessons(lessons, '', kept => learningNote({ lines: kept, proposals: waiting }));
    if (!lines.length && !waiting.length) return '';
    return learningNote({ lines, proposals: waiting });
  }

  /** What the next message should carry. Nothing, as long as the agent can still see what is current, and never a reason not to send it. */
  note(messages) {
    try {
      const current = this.currentNote();
      const last = noteInContext(messages);
      if (current === last) return '';
      if (current) return current;
      return !last || last === NO_LEARNING ? '' : NO_LEARNING;
    } catch {
      return '';
    }
  }
}
