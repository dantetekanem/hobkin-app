import { BRANCH_PREFIX, defaultBranch, gitWithin, isMerged } from './tree.mjs';

const git = gitWithin(5000);
const fullSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);

async function defaultTip(repo) {
  const branch = await defaultBranch(repo);
  if (!branch || branch.startsWith(BRANCH_PREFIX)) return { branch: null, tip: null };
  const refs = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`];
  const rows = await git(repo, 'for-each-ref', '--format=%(objectname) %(refname)', ...refs);
  const tips = rows.split('\n').map(row => row.split(' ')).filter(([, ref]) => refs.includes(ref)).map(([sha]) => sha);
  if (!tips.length) return { branch, tip: null };
  const tip = await git(repo, 'merge-base', '--independent', ...tips);
  return { branch, tip: fullSha(tip) ? tip : null }; // Neither local ref speaks for a diverged default branch.
}

// Reachable as a merge's side parent is not the same as having been a default-branch revision.
async function onFirstParentLine(repo, ancestor, head) {
  if (ancestor === head) return true;
  const distance = await git(repo, 'rev-list', '--first-parent', '--count', `${ancestor}..${head}`);
  return await git(repo, 'rev-parse', '--verify', `${head}~${distance}`) === ancestor;
}

/** Internal variant that also reports the resolved default branch name for ref-freshness caching. */
export async function deployCandidateWithBranch(repo, items, live) {
  const bases = new Map();
  for (const { landed } of items) {
    if (!fullSha(landed?.sha) || (landed.base != null && !fullSha(landed.base))) return { commit: null, branch: null };
    bases.set(landed.sha, landed.base);
  }
  if (!bases.size) return { commit: null, branch: null };
  try {
    const commit = await git(repo, 'merge-base', '--independent', ...bases.keys());
    if (!bases.has(commit)) return { commit: null, branch: null }; // Missing objects or incomparable landings.
    const { branch, tip } = await defaultTip(repo);
    if (!tip || await git(repo, 'rev-parse', '--is-shallow-repository') !== 'false') return { commit: null, branch };
    const tipAhead = await isMerged(repo, commit, tip);
    const onDefault = tipAhead ? await onFirstParentLine(repo, commit, tip) : await onFirstParentLine(repo, tip, commit);
    if (!onDefault) return { commit: null, branch };

    let cursor = commit;
    while (bases.has(cursor)) {
      const base = bases.get(cursor);
      bases.delete(cursor);
      if (base && (base === cursor || !await isMerged(repo, base, cursor))) return { commit: null, branch };
      cursor = base ?? await git(repo, 'rev-parse', '--verify', `${cursor}^1`);
    }
    if (bases.size || (live && cursor !== live)) return { commit: null, branch }; // An unlisted change or a gap since live.
    if (!live && !tipAhead && !await isMerged(repo, cursor, tip)) return { commit: null, branch };
    return { commit, branch };
  } catch {
    return { commit: null, branch: null }; // History we cannot read is not authority to deploy a different revision.
  }
}

/** The listed landings must account for one uninterrupted stretch of the default branch.
 * Local fast-forwards record their starting tip; for a hosted merge the first parent is its base.
 * A tracking ref is evidence about history, never the revision we offer to deploy. */
export async function deployCandidate(repo, items, live) {
  return (await deployCandidateWithBranch(repo, items, live)).commit;
}
