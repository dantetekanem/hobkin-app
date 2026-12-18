import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readVersioned } from './file-version.mjs';

// Lines the client app posts in Chat by itself, such as a review that became ready. Each says its news once, in
// the app's own words. Nothing asks a model and the main agent does not hear them: they are for the user to read.
const LOG = 'client-notices.jsonl';
const LONGEST_LINE = 600;
const LONGEST_NAME = 200;
const KEY = /^[\w.:@+/-]{1,200}$/;
const TONES = new Set(['critical', 'blocked', 'useful', 'quiet']);

const folderOf = root => join(root, 'runtime');
const plain = (value, longest) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, longest);

const cachedLogs = new Map();

function appendMany(root, events) {
  if (!events.length) return;
  mkdirSync(folderOf(root), { recursive: true, mode: 0o700 });
  appendFileSync(join(folderOf(root), LOG), events.map(event => `${JSON.stringify(event)}\n`).join(''), { mode: 0o600 });
}

function append(root, event) {
  appendMany(root, [event]);
}

function readLog(root) {
  const file = join(folderOf(root), LOG);
  return readVersioned(cachedLogs, file, () => {
    if (!existsSync(file)) return [];
    const notices = new Map();
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const event = JSON.parse(line);
        notices.set(event.key, { ...notices.get(event.key), ...event });
      } catch {
        // A line cut short by a crash costs that line and nothing else.
      }
    }
    return [...notices.values()];
  }, 32);
}

/**
 * Saves a line for Chat. `key` names what it is about, so the same news posted again adds nothing. `review`, when
 * given, names the review the line is about, so the app can open it from there. `asked`, when true, marks the line as
 * an answer to an explicit user action so the desk posts it immediately instead of holding it for a digest. Answers
 * whether it was new.
 */
export function postClientNotice(root, { key, line, tone = 'useful', review, asked = false }, now = Date.now()) {
  if (typeof key !== 'string' || !KEY.test(key)) throw Error('A client notice needs a key of letters, digits and . : @ + / - only.');
  const content = plain(line, LONGEST_LINE);
  if (!content) throw Error('A client notice needs its line.');
  if (readLog(root).some(entry => entry.key === key)) return false;
  const about = plain(review, LONGEST_NAME);
  append(root, {
    key,
    line: content,
    tone: TONES.has(tone) ? tone : 'useful',
    ...(about ? { review: about } : {}),
    ...(asked ? { asked: true } : {}),
    at: new Date(now).toISOString(),
  });
  return true;
}

const readyReview = entry => entry.key?.startsWith('review-ready:') && entry.review && entry.line;

/** Ready notices still needing merge confirmation, even if they were already posted. */
export const readyReviewNoticeIds = root => [...new Set(readLog(root).filter(entry => readyReview(entry) && !entry.reviewMerged).map(({ review }) => review))];

/** The caller has confirmed this review merged. Update every existing ready notice for it, never create one. */
export function markReviewNoticesMerged(root, review) {
  const matches = readLog(root).filter(entry => readyReview(entry) && entry.review === review && !entry.reviewMerged);
  appendMany(root, matches.map(({ key }) => ({ key, reviewMerged: true })));
  return matches.length > 0;
}

/** Existing merged notices for reconciling the saved view; no new posts are made from these rows. */
export const mergedClientNotices = root => readLog(root).filter(entry => readyReview(entry) && entry.reviewMerged);

/** What Chat has yet to say. */
export const clientNoticesToPost = root => readLog(root).filter(({ posted, line }) => !posted && line);

/** A notice line in hobkin's own place in Chat, with the review it names, if any. */
export const clientNotice = ({ key, line, tone, review, reviewMerged, asked, at }) => ({
  id: `notice:client:${key}`,
  role: 'notice',
  content: line,
  tone,
  ...(review ? { review } : {}),
  ...(reviewMerged ? { reviewMerged: true } : {}),
  ...(asked ? { asked: true } : {}),
  at,
});

/** Marked only once the view holding the line is saved, so a crash in between posts it again rather than never. Its id stops a second copy. */
export const markClientNoticesPosted = (root, notices) => appendMany(root, notices.map(({ key }) => ({ key, posted: true })));
