---
name: pre-deploy-check
description: Design a reusable local release check for a project's deploy unit, or replay affected journeys against an exact deploy candidate. Use for an optional walkthrough of a reviewed risky change or a pre-deploy candidate. Neither offer ships anything.
---

# Check a deploy candidate locally

**Design** produces a recipe. **Replay** follows one and produces evidence. Neither approves deployment. A declined offer starts nothing. A design request alone does not authorize starting services or launching a browser.

## Decide what earns a place

For an early risk offer, start from the review reason, reviewed head and change base. Compare the branch with that base; it isn't a live baseline. Select journeys that would expose the suspected regression. No pending deploy is needed.

For a deploy offer, identify the deploy unit from the release config, the candidate SHA from the proposal and the last verified live SHA for that unit. Compare those revisions, not the current branch to itself. If HEAD differs or local edits affect the result, don't reset the checkout or report proof for the proposed SHA. If the baseline is unknown, say so; narrow the scope from reviewed changes or ask which boundary to cover.

Trace each changed entry point, schema, package or worker to the user journey that consumes it. Shared changes can affect more than one unit; an adjacent directory alone is not a reason to test another app. Check the saved path map against imports, workspace manifests and release config. Investigate unmapped paths before excluding anything. If a recipe drifted, revise only the affected steps and show the new scope before running them.

Before setup, show the unit and revision, journeys in and why, journeys out and why, and approximate setup plus replay minutes. Ask one focused question if a missing boundary or substantial expansion changes that cost.

## Design once

Save the per-project recipe at the proposal's `docs/pre-deploy/<project-slug>.json` in the project, not in Hobkin's home. Link an existing how-to rather than duplicating it. Use concrete commands, fixture discovery, teardown and expected outcomes. Keep no credentials or previous PASS in the recipe. Once the recipe is part of a later candidate, Hobkin offers replay. Don't commit, merge or deploy merely to make it discoverable.

```json
{
  "setup": "Project-specific prerequisites, local target guard, empty and populated setup, safe teardown",
  "journeys": [{
    "unit": "store", "name": "Recover the saved cart",
    "paths": ["apps/store/cart", "packages/cart-model"], "minutes": 5,
    "steps": ["Add the seeded item to the cart; expect its title and quantity of one.", "Leave, return and reload; expect the same item and quantity." ]
  }]
}
```

Paths are repo-relative files or directory prefixes, not globs. Include shared inputs and consumers; `.` matches everything and is rarely appropriate in a monorepo. Minutes cover both data states for that journey. Replace the example with the project's actual actions. Record the required browser, request, server and worker signals and how to observe each.

## Replay for this candidate

1. Confirm the recipe and scope against the pinned revision. Use only authorized local services. Inspect effective database, storage and notification targets *before writes*. Use disposable local data, synthetic identities, and disabled outbound delivery. Stop on any ambiguous or nonlocal target.
2. Exercise an empty store using the supported setup. Record the fixtures it actually creates. Repeat against populated local data containing an identifiable prior record; rerun setup and prove the record survived unchanged and fixtures were not duplicated. Never wipe existing data. Find records by stable attributes rather than assumed IDs.
3. With current browser consent, open the loopback preview in the **visible Hobkin canvas**. Click or type through each included UI journey. At each step compare what appeared with what the recipe promised. Navigate away, return and reload to verify persistence. A screenshot, HTTP 200 or database count cannot prove a click worked. For an API or worker with no UI, exercise its actual boundary and verify the persisted outcome; mark canvas inapplicable with the reason.
4. Correlate browser console errors, failed requests and server/worker errors with the same actions and time window. For example, reaching the main screen of an app after sign-in while browser console inspection is unavailable establishes navigation, not an error-free browser. Standard seeds and demo content can also produce different journeys; name which dataset you used.
5. Record SHA, unit, setup state, action, expected and observed result, persistence proof, and signal coverage. Mark a broken step **FAIL**. Mark missing required instrumentation, data or an unexercised step **NOT VERIFIED**. Either prevents a pass for the scope. For a bug, give the shortest reproducible sequence; don't silently repair it. Stop only what you started and remove only disposable data you created. Return the findings to the deploy decision; don't deploy, roll back or infer live health.
