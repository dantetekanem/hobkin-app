import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readLiveHomeLock } from '../home-lock.mjs';
import { lastPlans, readPlans as askPlans } from '../plan-usage.mjs';
import { teamsSettingsFile } from '../teams-tiers.mjs';
import { tierNames } from '../tiers.mjs';
import { ChoiceLog, lessons } from './log.mjs';
import { shortName, tierModels } from './models.mjs';
import { openWindowsOf, planKey, planLine } from './outlook.mjs';

const REFRESH_MS = 5 * 60000;
/** A reading older than this says nothing about now. */
const TOO_OLD_MS = 12 * 3600000;

/** Where pi-extended-teams keeps what became of its choices, and hobkin its own. */
export const choicesFolder = home => join(dirname(teamsSettingsFile(home)), 'choices');

// Links a job done again to the first one, and says nothing of either: a job's name holds words of its title.
const idOf = name => createHash('sha256').update(name).digest('hex').slice(0, 32);
const ENDED = { completed: 'finished', failed: 'failed', incomplete: 'failed' };

function mayAsk(root, file) {
  try {
    return JSON.parse(readFileSync(join(root, 'client', file), 'utf8')).permissions !== 'all';
  } catch {
    return true;
  }
}

/**
 * Everything the main chat gets for choosing who does a job: the models of each tier, what is left of each
 * subscription, and what went wrong before. It decides; nothing here picks for it. No model is called for any of it.
 */
export class AgentChoices {
  constructor({ root, home, now = Date.now, readPlans = lastPlans, refreshPlans = askPlans }) {
    Object.assign(this, { root, home, now, readPlans, refreshPlans });
    this.log = home ? new ChoiceLog(choicesFolder(home)) : null;
    this.running = new Map();
    this.refreshing = null;
    this.refreshedAt = -Infinity;
  }

  models(tier) { return tierModels({ root: this.root, home: this.home, tier }); }

  /** Reads the subscriptions again in the background when the last reading is old. It never holds up a message. */
  refresh() {
    const now = this.now();
    if (!this.home || now - this.refreshedAt < REFRESH_MS) return this.refreshing ?? Promise.resolve();
    this.refreshedAt = now;
    this.refreshing = this.refreshPlans(this.root, { now }).catch(() => {}).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  facts() {
    const now = this.now();
    const tiers = Object.fromEntries(tierNames.map(tier => [tier, this.models(tier)]));
    const models = tierNames.flatMap(tier => tiers[tier]);
    const { plans, samples } = this.readPlans(this.root, now);
    const spent = new Set(models.map(model => model.subscription));
    const known = new Set(models.map(model => model.id));
    const nameOf = id => models.find(model => model.id === id)?.name ?? shortName(id);
    return {
      now, tiers, models, samples,
      plans: plans.filter(plan => spent.has(plan.id) && now - Date.parse(plan.at) <= TOO_OLD_MS && openWindowsOf(plan, now).length),
      unavailablePlans: plans.filter(plan => spent.has(plan.id) && plan.problem && (now - Date.parse(plan.at) > TOO_OLD_MS || !openWindowsOf(plan, now).length)),
      // A warning about a model no tier uses any more helps nobody.
      learned: this.log ? lessons(this.log.jobs(now).filter(job => known.has(job.model)), now, nameOf) : [],
    };
  }

  /** What to tell the main agent, with a key that changes only when the choice may, or null when there is nothing to choose. */
  note() {
    try {
      const facts = this.facts();
      const { now, tiers, plans, unavailablePlans = [], samples, learned } = facts;
      if (tierNames.every(tier => tiers[tier].length < 2) && !learned.length) return null;
      const key = JSON.stringify([
        tierNames.map(tier => tiers[tier].map(model => model.name)),
        plans.map(plan => planKey(plan, samples, now)),
        unavailablePlans.map(plan => `${plan.id}:unavailable`),
        learned.map(lesson => lesson.key),
      ]);
      return { key, text: this.describe(facts) };
    } catch {
      // The facts help a choice. They never stop a message.
      return null;
    }
  }

  describe({ now, tiers, models, plans, unavailablePlans = [], samples, learned }) {
    const planName = id => plans.find(plan => plan.id === id)?.name;
    const lines = ['Agent choices, for the next jobs you start with `hobkin session`. You decide the tier and the model.'];
    if (plans.length || unavailablePlans.length) {
      lines.push('', 'Subscriptions:',
        ...plans.map(plan => `- ${planLine(plan, samples, now)}`),
        ...unavailablePlans.map(plan => `- ${plan.name}: unavailable (${plan.problem})`));
    }
    lines.push('', 'Models by tier, for `--tier` and `--model`. The first is used when you name none:', ...tierNames.map(tier =>
      `- ${tier}: ${tiers[tier].map(({ name, subscription }) => `${name}${planName(subscription) ? ` (${planName(subscription)})` : ''}`).join(', ')}`));
    const asking = [['claude', 'Claude Code', 'claude-code.json'], ['antigravity', 'Antigravity', 'antigravity.json']].flatMap(([engine, program, file]) => {
      const names = [...new Set(models.filter(model => model.engine === engine).map(model => model.name))];
      return names.length && mayAsk(this.root, file) ? [`${names.join(', ')} (${program})`] : [];
    });
    if (asking.length) lines.push('', 'Limits:', `- ${asking.join(', ')}: may stop to ask the user before a risky step.`);
    if (learned.length) lines.push('', 'From earlier choices:', ...learned.map(({ text }) => `- ${text}`));
    return lines.join('\n');
  }

  weekLeft(subscription) {
    const now = this.now();
    const plan = this.readPlans(this.root, now).plans.find(({ id }) => id === subscription);
    return plan ? openWindowsOf(plan, now).find(({ id }) => id === '7d')?.leftPercent ?? null : null;
  }

  /** An earlier job is done again, because it did not do the work. */
  redone(name) {
    try {
      this.log?.replaced(idOf(name), this.now());
    } catch {
      // Only this mark is lost.
    }
  }

  /** A job was started: which model it spends, and what was left as it did. */
  started({ name, tier = 'mid', selection, replaces }) {
    if (!this.log) return;
    if (replaces) this.redone(replaces);
    try {
      const models = this.models(tier);
      const model = selection
        ? models.find(({ engine, model }) => engine === selection.engine && model === (selection.model ?? 'default'))
        : models.find(({ own }) => own);
      if (model) this.running.set(name, { tier, model: model.id, subscription: model.subscription, startedAt: this.now(), left: this.weekLeft(model.subscription) });
    } catch {
      // Only the line about this job is lost.
    }
  }

  ended({ name }, run, tokens = null) {
    const job = this.running.get(name);
    if (!job || !this.running.delete(name)) return;
    const { left, ...choice } = job;
    try {
      const now = this.weekLeft(job.subscription);
      this.log.add({
        id: idOf(name), tier: choice.tier, model: choice.model, subscription: choice.subscription, canEdit: true, startedAt: choice.startedAt, endedAt: this.now(),
        tokens, ended: ENDED[run?.status] ?? 'stopped', weekLeft: left === null || now === null ? null : [left, now],
      });
    } catch {
      // A full disk loses this line and nothing else.
    }
  }
}

/** `hobkin tiers models`: the note as it stands now, read fresh, for an agent that chooses without a message from the user. */
export async function tierModelsNow(root, { readPlans = askPlans } = {}) {
  const home = readLiveHomeLock(join(root, 'runtime'))?.teamsHome;
  if (!home) throw Error('hobkin must be running to list the models of each tier. If it is, restart it: the one running is older than this command.');
  await readPlans(root).catch(() => {});
  const choices = new AgentChoices({ root, home });
  return choices.describe(choices.facts());
}
