import { setTimeout as wait } from 'node:timers/promises';
import { readAllDecisions } from './decisions.mjs';
import { turnRunId } from './hobkin-ids.mjs';
import { readAnswers } from './questions.mjs';

const MINUTE = 60_000;
const BREATH = 2_000; // Same pause as watchAskTyping. Also separates successive handoff sheets.
const pauseFor = (ms, signal) => wait(ms, undefined, { signal });
const words = text => typeof text === 'string' ? text.trim().replace(/\s+/g, ' ').toLowerCase() : '';
const skip = message => ({ status: 'suppressed', message: `${message} No permission granted. Do not repeat this request in Chat or on a card.` });
const recheck = message => ({ status: 'recheck', message: `${message} Nothing shown or approved. Ask only what still needs the user.` });

// Only compare questions in this conversation. Old answers, defaults and a sender's account of a yes are not decisions.
function duplicates(root, source, since, questions) {
  const found = new Set();
  const matches = entry => questions.has(words(entry.question));
  const recent = since - MINUTE;
  for (const entry of readAllDecisions(root)) {
    const to = entry.answerTo;
    if (to?.kind !== 'chat' || (to.source && to.source !== source) || !matches(entry) || entry.retiredAt) continue;
    if (entry.answer === undefined || (!entry.byDefault && !entry.evidence && Date.parse(entry.answeredAt) >= recent)) found.add(words(entry.question));
  }
  for (const entry of readAnswers(root)) {
    if ((!entry.source || entry.source === source) && Date.parse(entry.at) >= recent && matches(entry)) found.add(words(entry.question));
  }
  return found;
}

// Compare the preceding reply on this exact thread without reading or relaying the user's words.
// A direct response makes the old question stale; it never proves which choice the user made.
async function repliedTo(app, source) {
  const turn = app.hobkins.records[source]?.turns;
  if (!(turn > 1)) return;
  const { runs } = await app.runtime.document();
  const current = runs[turnRunId(source, turn)]?.hobkin;
  const prior = runs[turnRunId(source, turn - 1)];
  if (current?.id === source && !current.from && prior?.status === 'completed') return prior.result?.text;
}

/** Bound by the sender of a real wake, never by parsing words in the transcript. Only ask_question uses this gate. */
export class HandoffQuestions {
  #interrupted = new AbortController();
  #asking = null;

  constructor(app, { jobs = [], messages = [], sessions = [] }, hasContext, pause = pauseFor) {
    this.app = app;
    this.hasContext = hasContext;
    this.pause = pause;
    this.sources = new Map();
    for (const job of jobs) this.sources.set(job.routineId, { job, at: Date.parse(job.since) });
    for (const session of sessions) this.sources.set(session.name, { session, at: Date.parse(session.endedAt) });
    // Mail is oldest first. A later message from the same agent replaces its earlier origin.
    for (const mail of messages) this.sources.set(mail.from, { mail, at: Date.parse(mail.at) });
  }

  interrupt() { this.#interrupted.abort(); }

  #current({ job, mail, session }) {
    const { runner, hobkins } = this.app;
    if (job) {
      // jobWoken removes this exact object; the next idle turn gets a different one even at the same timestamp.
      return runner.idle.get(job.id) === job && !runner.latestJobNotes.has(job.id)
        && !Array.from(runner.pendingNotes.values()).some(note => note.runId === job.id);
    }
    if (session) return !session.stopRunId;
    const record = hobkins.records[mail.from];
    // A direct send or steering note rotates count. Also fence a send in progress and newer undelivered mail.
    return record?.state === 'waiting' && record.last?.status !== 'interrupted' && record.count === mail.count && !hobkins.sending.has(mail.from)
      && !Object.values(hobkins.mail).some(next => next.to === 'main' && next.from.id === mail.from && next.id !== mail.id);
  }

  async ask({ source, urgent }, asked, signal, show) {
    if (source === undefined && this.sources.size === 1) source = this.sources.keys().next().value;
    const origin = this.sources.get(source);
    if (!origin) return recheck('Name the exact wake source (routineId, from or name) and ask about that agent alone.');
    // A completed session and its earlier idle replies share one identity even though the wake names differ.
    const scope = origin.session ? `session.${source}` : source;
    const key = JSON.stringify([scope, ...asked.map(item => words(item.question))]);
    if (this.#asking === key) return skip('This question is already in flight.');
    if (this.#asking) return recheck('Another handoff question is in flight. Check its result first.');
    if (!urgent && !this.hasContext()) return recheck('First give the findings and what is unresolved in visible Chat text.');
    const interrupted = this.#interrupted.signal;
    const stop = signal ? AbortSignal.any([signal, interrupted]) : interrupted;
    const { app } = this;
    const questions = new Set(asked.map(item => words(item.question)));
    const began = app.now();
    const since = Number.isFinite(origin.at) ? origin.at : began;
    const activity = () => {
      const record = origin.mail && app.hobkins.records[source];
      return record && record.count === origin.mail.count ? Math.max(since, Date.parse(record.last?.at) || 0) : since;
    };
    this.#asking = key;
    try {
      if (!urgent) {
        // One timer, plus at most one extension for the sending turn finishing while we waited. Never await a
        // turn ending: it may itself be waiting for main. No sheet is reserved and no answer clock is running.
        for (let attempt = 0; attempt < 2 && !stop.aborted; attempt++) {
          const due = Math.max(began + BREATH, Math.min(activity(), app.now()) + MINUTE);
          const left = due - app.now();
          if (left <= 0) break;
          await this.pause(left, stop);
        }
      }
      const direct = origin.mail && !stop.aborted ? await repliedTo(app, source) : origin.job?.latestUserNote?.inReplyTo;
      if (signal?.aborted) return { status: 'cancelled' };
      if (interrupted.aborted || app.closing || app.runner.stopped) return skip('The turn changed or stopped. Read the latest input first.');
      if (!urgent && (!this.#current(origin) || activity() + MINUTE > app.now())) {
        return skip('The agent is handling this, the user replied there, or the handoff changed. Check its current state and wait for fresh evidence.');
      }
      const known = duplicates(app.runtime.directory, scope, since, questions);
      if (direct) known.add(words(direct.trim().split('\n').at(-1)));
      const remaining = asked.filter(item => !known.has(words(item.question)));
      if (!remaining.length) return skip('A question is pending or received a reply. Check the original, not an agent paraphrase.');
      if (!urgent && !this.hasContext(true)) return recheck('Wait for the findings to reach Chat and check the latest input.');
      if (!urgent && app.presence?.().occupied) return recheck('The user is writing or another question is open. Leave it alone until quiet.');
      return await show(scope, remaining);
    } catch (error) {
      if (signal?.aborted) return { status: 'cancelled' };
      if (interrupted.aborted) return skip('Read the new user input first.');
      throw error;
    } finally {
      this.#asking = null;
    }
  }
}
