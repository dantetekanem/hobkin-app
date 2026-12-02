# One offline YOLO comparison

Question: would recognizing GitHub's specific plan restriction, **only when the branch independently confirms protection is disabled**, have made any previously held PR eligible? Both sides use committed local `main` (`125128dcb6481ceca8c8b30ca8d5a2c9cf6f355e`), not today's working tree or necessarily the binary running on an archive date.

`archive.py` reads frozen backup members; `replay.mjs` reads JSON lines from stdin and prints counts and individual changes. Neither is installed in Hobkin. Do not point the replay at a running host. No `gh`, polling, review requests or merge calls are needed.

**Interpretation.** A row represents eligibility at an observation, not a recorded invocation, an actual merge, or an avoided prompt. The same item can appear on multiple days. A single independent hold decides both policies even if host evidence is missing. No known holds plus missing gate or host evidence means **unknown**, never eligible. Counts of individual holds overlap. A later manual merge, a present-day branch setting and a successful check on another head are not inputs.

### Reproduce from the repository root

Use Python 3, Bun, and the repository's already installed `packages/hobkin` dependencies. In Bash:

```bash
set -o pipefail
python3 -B -m unittest discover -s scripts/yolo-replay -p test_archive.py
bun test scripts/yolo-replay/replay.test.mjs
python3 -B scripts/yolo-replay/archive.py \
  ~/.hobkin-backups/hobkin-backup-2026-11-{27,28,29,30}T*.zip \
  ~/.hobkin-backups/hobkin-backup-2026-12-01T*.zip |
  bun scripts/yolo-replay/replay.mjs
```

The five daily snapshots yielded 9, 8, 18, 12 and 18 observations. Of 74 surveyed open own-PR entries, 65 matched a chosen project and an open journal item by branch and URL. They cover 28 items. The sanitized input stream's SHA-256 was `8d817089bd3dec78ed534f93fd3abd6443c5eda6fa7ea3935c8b6fa350e68e4c`.

All 65 were held on both sides: the automatic PR switch was off. Other observed holds included no rating (47) and no hosted CI (16). Finances `d73258`, one of the prior study's four above-floor changes, had the PR-switch and no-CI holds on all three days it appeared. **Changed decisions: none.** Fresh protection evidence was unavailable in 65/65. There were no newly eligible changes to score against adverse outcomes or manual merges. This does not estimate a false-approval rate, reconstruct all 47 earlier ratings, or demonstrate a prompt saved. In particular, later evidence for hobkin-api #69 is not evidence for `a36763`. Snapshots can miss PRs opened and closed between backups.

**Recorded decisions, separate denominator.** `python3 -B scripts/yolo-replay/archive.py --recorded-holds ~/.hobkin-backups/hobkin-backup-2026-12-01T01-18-46.zip | bun scripts/yolo-replay/replay.mjs` replays the two exact unlisted-rules denials in the retained item journals. Both are hobkin-api, at `2026-11-30T01:49:42.484Z`: `9b6fcb` (`8b3e87f`, PR #64) and `18beb2` (`b68fd15`, PR #65). Both were held; both counterfactuals are **unknown**, not approvals. Neither note records whether the rules denial was plan-specific or forbidden, or the independent branch response. These notes come from a helper shared with the proof lane; neither their existence nor a later proof-lane merge establishes that rated YOLO could merge. Do not add these to the 65 archive observations.

**Complete captures.** `replay.test.mjs` supplies synthetic, decision-bound controls separately from the archive sample. Both policies run the native change gates (`holdsOf`) and the native fresh PR gates (`pullHolds`) against a memory-only host reader. A strict branch read (`explicitPullHolds`) must corroborate the specific plan error before the proposed reader represents that denial as an empty ruleset. No other response changes. Eligibility requires the original exact-head checks, positive hosted check count and all other gates. Unknown optional fallback history is not treated as passing. A full-capture result is conditional on the inputs having actually been recorded together: stamps bind native gate inputs, pass history and host responses to the item, head and observation; an envelope is not independent evidence of provenance. The archive adapter never creates such a tape from present-day reads. The checkout's local default branch must match the captured default for full-capture comparisons; no project checkout is opened.
