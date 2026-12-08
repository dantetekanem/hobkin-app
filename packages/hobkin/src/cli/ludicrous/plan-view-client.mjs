import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from '../migration/admission.mjs';

const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const semanticId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const areaId = /^[a-z0-9][a-z0-9-]{0,40}$/;
export const validPlanRunId = value => typeof value === 'string' && !controls.test(value) && semanticId.test(value);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const limitBytes = 1024 * 1024;
const unavailable = () => Error('Published plan unavailable from the selected live Hobkin host for that exact run. No saved plan was read.');

async function limitedJson(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > limitBytes) throw unavailable();
      text += decoder.decode(value, { stream: true });
    }
  } finally { await reader.cancel().catch(() => {}); }
}

function projectReceipt(body, home, runId, token) {
  const invalid = () => { throw unavailable(); };
  const label = (value, max) => typeof value === 'string' && value.length <= max && !controls.test(value.replace(/[\n\t]/g, ''))
    && !value.includes(token) && !value.includes(home) ? value : invalid();
  const nullable = (value, max) => value === null ? null : label(value, max);
  const id = value => validPlanRunId(value) ? label(value, 256) : invalid();
  const list = (value, max, project) => Array.isArray(value) && value.length <= max ? value.map(project) : invalid();
  const areaKey = value => typeof value === 'string' && areaId.test(value) ? id(value) : invalid();
  const distinct = (values, identity = value => value) => { if (new Set(values.map(identity)).size !== values.length) invalid(); };
  if (!exact(body, ['ok', 'home', 'run']) || body.ok !== true || body.home !== home) invalid();
  const run = body.run;
  if (!exact(run, ['id', 'slug', 'name', 'phase', 'planned', 'tier', 'plan']) || run.id !== runId || run.planned !== true
    || !['plan-ready', 'stopped'].includes(run.phase) || ![30, 50, 100].includes(run.tier)
    || !exact(run.plan, ['areas', 'questions'])) invalid();
  if (!Array.isArray(run.plan.areas) || run.plan.areas.length === 0) invalid();
  const areas = list(run.plan.areas, 24, area => {
    if (!exact(area, ['id', 'name', 'depends', 'summary'])) invalid();
    const depends = list(area.depends, 24, areaKey);
    distinct(depends);
    return { id: areaKey(area.id), name: label(area.name, 16384), depends, summary: nullable(area.summary, 16384) };
  });
  const questions = list(run.plan.questions, 128, question => {
    if (!exact(question, ['id', 'question', 'options', 'pick', 'why'])) invalid();
    const options = list(question.options, 64, option => {
      if (!exact(option, ['id', 'label'])) invalid();
      return { id: id(option.id), label: label(option.label, 16384) };
    });
    distinct(options, option => option.id);
    const pick = id(question.pick);
    if (!options.some(option => option.id === pick)) invalid();
    return { id: id(question.id), question: label(question.question, 16384), options, pick, why: nullable(question.why, 16384) };
  });
  distinct(areas, area => area.id);
  distinct(questions, question => question.id);
  return { source: 'live-published-plan', liveVerified: true, approvalVerified: false, run: {
    id: id(run.id), slug: id(run.slug), name: label(run.name, 16384), phase: run.phase, planned: true, tier: run.tier, plan: { areas, questions },
  } };
}

// Discover only the authenticated host for the requested, physically canonical home. No UI actions,
// retries or saved-run/plan traversal, including when migration admission or the receipt fails.
export async function readPublishedPlan(requestedRoot, runId) {
  if (!validPlanRunId(runId)) throw unavailable();
  try {
    const home = await realpath(requestedRoot);
    if (controls.test(home) || (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration')) throw unavailable();
    resolveDataRoot(home);
    const client = join(home, 'client');
    const file = join(client, 'host.json');
    const info = await lstat(file);
    if (!(await lstat(client)).isDirectory() || !info.isFile() || info.size > 8192) throw unavailable();
    const { port, token } = JSON.parse(await readFile(file, 'utf8'));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)
      || home.includes(token) || runId.includes(token)) throw unavailable();
    const response = await fetch(`http://127.0.0.1:${port}/ludicrous/plan/show`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), 'content-type': 'application/json' },
      body: JSON.stringify({ run: runId }),
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw unavailable();
    }
    return projectReceipt(await limitedJson(response), home, runId, token);
  } catch { throw unavailable(); }
}

export function formatPublishedPlan({ run }) {
  // Keep public multiline prose on one display line; it must not impersonate headings or controls.
  const prose = text => text.replace(/[\n\t]/g, ' ');
  const lines = [`Ludicrous mode — published plan ${run.id}`, `Title: ${prose(run.name)}`, `Project: ${run.slug}`, `Phase: ${run.phase} (${run.tier} agents)`, 'Planner recommendations/defaults only; approval not verified.', 'Areas:'];
  for (const area of run.plan.areas) {
    lines.push(`  ${area.id}: ${prose(area.name)}${area.depends.length ? ` (depends on: ${area.depends.join(', ')})` : ''}`);
    if (area.summary) lines.push(`    ${prose(area.summary)}`);
  }
  lines.push('Questions:');
  for (const question of run.plan.questions) {
    lines.push(`  ${question.id}: ${prose(question.question)}`);
    for (const option of question.options) lines.push(`    ${option.id}: ${prose(option.label)}${option.id === question.pick ? ' (planner recommendation)' : ''}`);
    if (question.why) lines.push(`    Recommendation rationale: ${prose(question.why)}`);
  }
  return `${lines.join('\n')}\n`;
}
