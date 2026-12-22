import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { hobkinSkills } from '../skills-extension.mjs';
import { BUILD_GUIDES, buildPartsFor } from './build-directions.mjs';
import { fileKind } from './build-facts.mjs';
import { pulseFile, writePulseRecord } from './build-pulse-run.mjs';
import { armOf, buildSetting } from './build-settings.mjs';
import { hobkinCommand } from './chat.mjs';
import { acceptanceCriteria } from './controls.mjs';
import { readMachines } from './machines.mjs';
import { itemLanding, readItems } from './store.mjs';
import { gitOrNothing, knownDefaultBranch } from './tree.mjs';

/*
 * What a build is started with beyond its request (097-build-pulse). Every build is watched: its run gets a record the pulse keeps as it
 * works, so the two arms are compared by what hobkin saw and not by what a report says. Only a build in the `pulse` arm reads the directions
 * in parts, and only an ordinary one is spoken to.
 */

// The kinds of item that change behaviour, which is what a spec is written for.
const SPEC_KINDS = ['feature', 'improvement', 'fix', 'security'];
// An item with a branch that has not landed is work another build's change can run into.
const UNFINISHED = ['doing', 'branch', 'pr'];
const MOST_OTHERS = 20;

/** The command that prints each guide a build's directions name, for its request's `work.guides`. */
export const buildGuides = root => Object.fromEntries(BUILD_GUIDES.map(topic => [topic, hobkinCommand(root, `guide ${topic}`)]));

/** The paths a branch changes from the default branch, or none when git cannot say. */
async function changedOn(cwd, base) {
  if (!base) return [];
  const names = await gitOrNothing(cwd, 'diff', '--name-only', `${base}...HEAD`);
  return (names ?? '').split('\n').filter(Boolean);
}

/**
 * Writes the record of one run of a build and returns what its harness request gains: the record's path, and in the `pulse` arm the parts
 * its directions are put together from. An item is in the same arm on every run, so its runs can be compared with another item's.
 */
export async function startBuild(root, project, item, { run, startedAt, cwd }) {
  const { slug } = project;
  // With classic, as Work starts, a build is what it was before: no pulse is loaded and no record is kept. Only the pulse arm and the split,
  // whose classic half is the comparison's other side, are watched.
  if (buildSetting(root, slug) === 'classic') return {};
  const arm = armOf(root, slug, item.id);
  const parts = buildPartsFor(item, { checklist: acceptanceCriteria(item.brief ?? '').length > 0 });
  // A review, a rebase and a readiness check have another order of work, so nothing is said to them. They are still watched.
  const ordinary = parts.includes('order');
  // Work that is only models and tests changes no behaviour, so no spec is asked of it.
  const proofWork = parts.includes('proofs');
  // Only a default branch that is known: a guess at it would be the run's own branch, which changes nothing from itself.
  const base = (await knownDefaultBranch(cwd).catch(() => '')) || null;
  const file = pulseFile(root, slug, run);
  const items = readItems(root, slug);

  writePulseRecord(file, {
    version: 1,
    arm,
    speaks: arm === 'pulse' && ordinary,
    home: root,
    slug,
    run,
    item: { id: item.id, kind: item.kind ?? null, title: item.title },
    parts,
    branch: item.branch ?? null,
    defaultBranch: base,
    startedAt,
    skills: hobkinSkills(root).map(skill => basename(dirname(skill))),
    specs: ordinary && !proofWork && SPEC_KINDS.includes(item.kind) && existsSync(join(cwd, '_specs')),
    specOnBranch: (await changedOn(cwd, base)).some(path => fileKind(path) === 'spec'),
    hosted: itemLanding(root, project, item, items) !== 'off',
    inflight: items
      .filter(other => other.id !== item.id && other.branch && UNFINISHED.includes(other.state))
      .slice(-MOST_OTHERS)
      .map(({ id, title, branch }) => ({ id, title, branch })),
    machines: readMachines(root, slug)?.machines ?? [],
    commands: { evidence: hobkinCommand(root, `work evidence ${slug} "$(git rev-parse HEAD)"`), howto: hobkinCommand(root, 'guide') },
  });
  return { buildPulse: file, ...(arm === 'pulse' ? { buildParts: parts } : {}) };
}
