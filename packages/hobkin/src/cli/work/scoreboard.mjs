import { readItems, readProjects } from './store.mjs';

const QUICK_MS = 3000;
// The card stands for what is on it, so counting it would count those twice.
const CARD = 'pending';
const REQUEST_SOURCES = ['work-allowance', 'learning'];
const CLEAN_OUTCOMES = ['held', 'quiet'];
const NO_EVENTS = 'No events yet, so there is nothing to score.';

const counted = (count, one, many) => `${count} ${count === 1 ? one : many}`;

function listed(parts) {
  const words = parts.filter(Boolean);
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

const landedOn = (root, slug) => readItems(root, slug).flatMap(({ landed }) => (landed ? [{ ...landed, slug }] : []));

/** Every project ever chosen, because one dropped since still merged what it merged. */
export const landedRecords = root => readProjects(root).flatMap(({ slug }) => landedOn(root, slug));

// A branch brings along what it was built on, and all of it shares the merge's commit. A merge on the remote says nothing about what was read.
function mergeTotals(landed) {
  const here = landed.filter(({ route }) => route !== 'remote');
  const merges = [...new Map(here.map(record => [`${record.slug}:${record.sha}`, record])).values()];
  const page = merges.filter(({ read }) => read === 'page').length;
  const diff = merges.filter(({ read }) => read === 'diff').length;
  return {
    total: merges.length,
    opened: page + diff,
    page,
    diff,
    remote: landed.length - here.length,
  };
}

function broughtLine({ brought: { decisions, reports, requests }, acted }) {
  const asked = listed([
    decisions && counted(decisions, 'decision', 'decisions'),
    reports && counted(reports, 'report with a next step', 'reports with a next step'),
    requests && counted(requests, 'request', 'requests'),
  ]);
  const did = listed([
    acted.answered && `answered ${acted.answered}`,
    acted.opened && `opened ${acted.opened}`,
    acted.merged && `merged ${acted.merged}`,
    acted.declined && `said no to ${acted.declined}`,
    acted.sentBack && `sent ${acted.sentBack} back`,
  ]);
  const answer = did ? `You ${did}.` : asked && 'You acted on none of it.';
  return [`Brought you ${asked || 'nothing to decide'}.`, answer].filter(Boolean).join(' ');
}

const attentionLine = ({ answers, merges }) => [
  answers.total && `${answers.under3s} of ${counted(answers.total, 'answer', 'answers')} came in under 3 seconds.`,
  merges.total && `${merges.opened} of ${counted(merges.total, 'merge', 'merges')} had the page or diff opened.`,
].filter(Boolean).join(' ');

function settledLine({ settled: { recalled, nothingNew, watchesClosed, harnessFixes } }) {
  const alone = listed([
    recalled && counted(recalled, 'recalled answer', 'recalled answers'),
    nothingNew && counted(nothingNew, 'check with nothing new', 'checks with nothing new'),
    watchesClosed && counted(watchesClosed, 'watch closed clean', 'watches closed clean'),
    harnessFixes && counted(harnessFixes, 'fix filed on itself', 'fixes filed on itself'),
  ]);
  return alone && `Settled alone: ${alone}.`;
}

/**
 * What hobkin brought, what came of it and what it settled alone. The fight is working when calls fall and the share read stays up.
 * Only sums over what was recorded, so anything it has no record of gets no line. A decision answered on screen counts its seconds there, and one in the tab how long it was open.
 */
export function scoreboard(events, landed) {
  let decisions = 0;
  let answered = 0;
  let requests = 0;
  let declined = 0;
  let sentBack = 0;
  let recalled = 0;
  let nothingNew = 0;
  let watchesClosed = 0;
  let harnessFixes = 0;
  let timedTotal = 0;
  let timedUnder3s = 0;
  const askingIds = [];
  const reportsOpened = new Set();

  for (const event of events) {
    switch (event.type) {
      case 'decision_filed':
        if (event.source !== CARD) decisions += 1;
        break;
      case 'decision_answered':
        if (event.source !== CARD) answered += 1;
        break;
      case 'run_finished':
        if (event.next) askingIds.push(event.id);
        if (event.triage === 'nothing') nothingNew += 1;
        break;
      case 'notice_posted':
        if (REQUEST_SOURCES.includes(event.source)) requests += 1;
        break;
      case 'report_read':
      case 'report_messaged':
        reportsOpened.add(event.id);
        break;
      case 'question_ended':
        if (event.how === 'answered') {
          timedTotal += 1;
          if (event.ms < QUICK_MS) timedUnder3s += 1;
        }
        break;
      case 'decision_read':
        timedTotal += 1;
        if (event.ms < QUICK_MS) timedUnder3s += 1;
        break;
      case 'done_declined':
        declined += 1;
        break;
      case 'done_sent_back':
        sentBack += 1;
        break;
      case 'decision_recalled':
        recalled += 1;
        break;
      case 'launch_closed':
        if (CLEAN_OUTCOMES.includes(event.outcome)) watchesClosed += 1;
        break;
      case 'harness_filed':
        harnessFixes += 1;
        break;
      default:
        break;
    }
  }

  let opened = 0;
  for (const id of askingIds) {
    if (reportsOpened.has(id)) opened += 1;
  }
  const merges = mergeTotals(landed);

  const board = {
    events: events.length,
    brought: {
      decisions,
      reports: askingIds.length,
      requests,
    },
    acted: {
      answered,
      opened,
      merged: merges.total,
      declined,
      sentBack,
    },
    answers: { total: timedTotal, under3s: timedUnder3s },
    merges,
    settled: {
      recalled,
      nothingNew,
      watchesClosed,
      harnessFixes,
    },
  };
  const lines = events.length ? [broughtLine(board), attentionLine(board), settledLine(board)].filter(Boolean) : [NO_EVENTS];
  return { ...board, lines };
}
