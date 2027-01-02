import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { reportTriage } from './reports.mjs';

// A finished report waits for this, so a stuck editor can only hold it back this long.
const TIME_LIMIT_MS = 180000;
const MOST_PROMPT_BYTES = 65536;

const CODE = /`([^`\n]+)`/g;
const LINK = /https?:\/\/[^\s)>\]]+/g;
const CARD_LINK = /!\[[^\]\n]*\]\((?:<(https?:\/\/[^>\n]+)>|(https?:\/\/[^\s)\n]+))\)/g;
const NUMBER = /\d[\d.,:]*\d|\d/g;

/** The parts of a report an edit may not touch: words can change, and these are the evidence. */
export const fixedParts = text => [
  ...[...text.matchAll(CODE)].map(([, code]) => code),
  ...(text.match(LINK) ?? []),
  ...(text.match(NUMBER) ?? []),
];

const cardUrls = text => [...text.matchAll(CARD_LINK)].map(match => match[1] ?? match[2]);

const triageOf = text => reportTriage({ status: 'completed', result: { text } });
const triageLevel = text => triageOf(text)?.level;

const allKept = (from, into) => fixedParts(from).every(part => into.includes(part));
const cardsKept = (draft, edited) => {
  const editedCards = new Set(cardUrls(edited));
  return cardUrls(draft).every(url => editedCards.has(url));
};

function changesNoFact(draft, edited) {
  const draftTriage = triageOf(draft);
  const editedTriage = triageOf(edited);
  return editedTriage?.level === draftTriage?.level
    && editedTriage?.next === draftTriage?.next
    && allKept(draft, edited)
    && allKept(edited, draft)
    && cardsKept(draft, edited);
}

/** True for internal Work mode runs whose structured reports should skip prose rewriting. */
export function isInternalWorkRun(request) {
  if (!request || typeof request !== 'object') return false;
  if (request.work) return true;
  const id = String(request.id ?? '');
  const scheduleId = String(request.scheduleId ?? '');
  return id.startsWith('work:') || scheduleId.startsWith('work.') || scheduleId.startsWith('work:');
}

/** Routes report editing to the `fast` tier at `low` effort, falling back to `config.background` at `low` effort. */
export function reportEditorBinding(config) {
  const fast = config?.tiers?.fast;
  if (fast?.model) {
    return { harness: 'pi', model: fast.model, effort: 'low' };
  }
  const background = config?.background ?? {};
  return { harness: 'pi', model: background.model ?? null, effort: 'low' };
}

function isReportToEdit(result) {
  if (result.status !== 'completed') return false;
  if (result.workCheckpoint) return false;

  const level = triageLevel(result.text);
  return Boolean(level) && level !== 'nothing';
}

/**
 * Hobkin's own last pass over a report, whoever wrote it, using the concise report guide in `prompts/humanizer-report.md`.
 * It can only ever improve the words: anything that goes wrong leaves the report as it was written.
 * The draft stays in the session of the job named by `editedBy`.
 */
export async function editReport(result, { root, binding, runHarness, signal, request = null, timeLimitMs = TIME_LIMIT_MS }) {
  if (isInternalWorkRun(request) || !isReportToEdit(result) || signal?.aborted) return result;
  if (Buffer.byteLength(result.text) > MOST_PROMPT_BYTES) return result;

  try {
    const jobs = join(root, 'jobs');
    mkdirSync(jobs, { recursive: true, mode: 0o700 });

    const id = randomUUID();
    const limit = AbortSignal.timeout(timeLimitMs);
    const edit = await runHarness({
      ...binding,
      id,
      harness: 'pi',
      purpose: 'humanizer',
      cwd: root,
      prompt: result.text,
      sessionFile: join(jobs, `${id}.jsonl`),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });

    const usable = edit.status === 'completed' && changesNoFact(result.text, edit.text ?? '');
    return usable ? { ...result, text: edit.text, editedBy: id } : result;
  } catch {
    return result;
  }
}
