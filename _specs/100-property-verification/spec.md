---
{
  "id": "100-property-verification",
  "title": "Check approved properties while Work is idle",
  "kind": "work",
  "status": "doing",
  "depends": ["050-tla-proofs", "098-check-evidence", "099-safety-work"],
  "updated": "2026-12-14"
}
---
# Check approved properties while Work is idle

## Outcome

Work can try to disprove a rule against a committed change. The user chooses each rule. Change Review reads the result without running the check again. If the same input breaks the rule in a fresh sandbox, the user can replay it and decide separately whether to fix it.

## Decisions

### Trying the Reports example

Start with `hobkin work verify catalog hobkin-app --bound` after the example is committed. Inspect the rule and its adapter. These commands take a full commit ID, not a branch name. Approval uses the digest printed for the current project HEAD, not the commit ID.

```text
hobkin work verify approve hobkin-app reports-paging DIGEST
hobkin work verify status hobkin-app FULL_COMMIT
hobkin work verify run hobkin-app FULL_COMMIT reports-paging
hobkin work verify replay hobkin-app reports-paging FULL_COMMIT
hobkin work verify revoke hobkin-app reports-paging
```

Approval opts that project and rule into idle Work. A named run also works outside Work hours and can take a check too expensive to start automatically. A run reuses a finished result; replay requires a recorded violation and leaves the finding intact. Revocation hides previous evidence immediately without terminating a running check. No rule is approved by default, including this example.

### From a proposal to an executable rule

`hobkin work verify catalog PROJECT [FULL_COMMIT]` reads paired TLA+ modules and configurations under `_specs/tla/` and single-line annotations in `_specs/*/spec.md`. For example:

```text
<!-- hobkin-property: {"id":"keep-queue","rule":"Restart preserves the queue.","files":["src/queue.ts"]} -->
```

A proposal alone runs nothing. `_specs/properties.json` binds an ID to an adapter, or declares a standalone rule. See `_specs/properties/reports-paging.mjs`. List every subject and local dependency in `files` using literal Git paths. Work stages only those files and the adapter or fixtures, not the checkout, secrets from the user's environment, symlinks or an installed dependency tree. Use synthetic inputs only. There is no package installation. Changing a rule, adapter, linked specification, configuration or browser fixture invalidates its approval. Subject changes need fresh evidence, not fresh approval.

- Hegel: a JS or TS module exports a default function from action IDs to a boolean or promise of one. Begin each case from clean state. The adapter implements the faults (for example, by replacing storage or reordering deliveries). Default actions are `restart`, `timeout`, `write-interrupted` and `reorder`. Defaults: 16 cases, up to 6 steps; maximum 100 cases, 30 steps. Only `false` starts shrinking. Exceptions, inconsistent replays and tool problems are inconclusive. The runtime requires the bundled-compatible Hegel 0.6.3 distribution and macOS `sandbox-exec`.
- Bombadil: specify `engine: "bombadil"`, a TypeScript `adapter`, an HTML `fixture` and a finite synthetic `.bin` `traceFile`. Approval additionally requires `--browser`. The local binary and browser are optional. Only `--reproduce` runs: Bombadil 0.8's random exploration stops by time, not completed actions. The saved reference identifies the approved trace in Git; no browser captures are copied to Review. The CLI contract is tested with an injected executor, not a live browser.

### Time and scheduling

One worker per Hobkin home. Idle Work requires auto-pick, open hours and an unpaused chosen project. It uses the surveyed change's actual Git diff or the default tip's first parent. Unknown bases select conservatively. It checks again for foreground work and approval before each rule. It does not interrupt a running rule because it was slow. A restart retries an abandoned rule and keeps completed ones. Explicitly retry a tool error after fixing its cause.

The goals are a median below 2 seconds and a 90th percentile below 5 seconds. The 10-second planning ceiling is shared across the change, including earlier visits. Estimates start at 1.5 seconds for Hegel and 4.5 seconds for browser replay unless `estimateMs` is given. Local measurements update those estimates. A check that no longer fits stays pending for a named run. The timing summary covers the last 100 completed heads' accumulated check durations, including sandbox setup, not queue time, catalogue reads or idle gaps. A stalled observation does not release the lock or change a verdict.

The project keeps approvals and per-commit checkpoints under its local Work state. Review reads only approved IDs, states and durations for the exact head, never traces. Property evidence cannot satisfy test, proof, release or grade requirements. A confirmed violation holds YOLO auto-merge at the decision point. An unfinished check is neither a pass nor a new merge gate. No job waits for exploration and no automated repair is requested.

## Out of scope

Automatic approval, production fault injection, installing tools, browser exploration on a timer, running arbitrary commands from the manifest, and fixing discovered product defects.

## Acceptance

- A1. Proposals cannot run before approval. A changed adapter or configuration cannot reuse the old approval.
- A2. Foreground work gets the next turn. An overrun does not fail the rule or reset the change's remaining allowance on restart.
- A3. A real regression produces a short replayable sequence; tool failures and non-reproducing results do not become violations.
- A4. Review shows current evidence once per section without a new model pass. Another commit cannot inherit it. Only a confirmed violation adds a YOLO hold.
- A5. A browser check needs separate consent and a finite recorded scenario. Missing tools are not failures of the software.

## Proof

- A1. `packages/hobkin/test/cli-work-verification-catalog.test.mjs` › approval digest binds each declaration and its inputs but not subject bytes or unrelated rules
- A2. `packages/hobkin/test/cli-work-verification.test.mjs` › a partly used ceiling survives a new worker and does not charge time spent waiting for an idle turn
- A3. `packages/hobkin/test/cli-work-verification-flow.test.mjs` › the shipped Reports rule runs against real code, then saves and replays a regression without touching the checkout
- A4. `packages/change-review/test/property-evidence.test.ts` › reviewChange integrates exact-head propertyChecks read-only with no new LLM calls, no floor changes, and no risky auto-fix elevation
- A5. `packages/hobkin/test/cli-work-verification-engine.test.mjs` › Bombadil replays the approved finite trace, confirms in a clean workspace, and can replay the saved finding

The inductive models are `_specs/tla/work/PropertyVerification.tla`, `PropertyRunner.tla` and `PropertyReview.tla`. They model the decisions, not the host OS, sandbox implementation or runner correctness.
