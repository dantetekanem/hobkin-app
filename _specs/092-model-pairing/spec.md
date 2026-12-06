---
{
  "id": "092-model-pairing",
  "title": "Pairing models: which model each agent and each subagent runs on, and what it lands",
  "kind": "work",
  "status": "draft",
  "depends": ["017-model-tiers", "033-claude-code-agents", "046-teams-layer", "053-work-control-room", "058-review-turns-and-ratings"],
  "updated": "2026-12-05"
}
---
# Pairing models: which model each agent and each subagent runs on, and what it lands

## Outcome

The user chooses a model for what an agent *reads* and a model for what it *writes*, per tier, and the choice is per provider: a Pi lead on OpenAI Codex with reads on Claude's Haiku, so two subscriptions pay for one agent's work; the other way round on a day Codex is nearly spent. The choice is written once, in hobkin's own settings, and reaches the subagent rail the agent actually uses. Nothing is retyped, nobody edits a teammates settings file by hand. The user's words, 2026-12-04: "i want to use haiku 5.5 from claude in isolated agents, not only luna, so quota is shared", and "this is in subagents only (so support to third party and this would probably work with pi-extended-teams)".

The same change makes the result legible. For every model the user runs, hobkin can say how much of its work *landed* — merged, sent back, declined, abandoned mid-conversation — and how many tokens and turns that took, so "which model is earning its keep" is a fact from the last month rather than an impression. The user's words, 2026-12-05: "a clear signal of good results is merging code, pushing, commit, and not closing mid talk". Pairing and measuring are one spec because they need the same thing: hobkin must know which model ran each piece of work. Today it knows that for its own runs and helpers, and not for the agents an agent starts.

## What the user controls

| In hobkin | What the choice means |
| --- | --- |
| **Settings → Models**, a tier card | Two child bindings per tier: **Reads** and **Writes**. Each is one of Pi's models or one of Claude Code's, with its thinking level. A tier left without them runs its subagents on its own model, which is what it does today, and its own binding keeps running hobkin's runs. |
| **The model list** | Unchanged: Pi's models for the connected providers, then the Claude Code group. A Claude choice is a binding to Claude Code, not a separate engine switch. |
| **⌘N** | Unchanged for the lead. The engine chosen there is the lead's engine; the tier cards still decide the subagents. |
| An agent's tier label | Opens the lightbox on that tier, showing both bindings. |
| `hobkin models report` | Per model, for a window: what landed, what was sent back, what the user declined, what was abandoned mid-turn, tokens and turns to land, and which agents used it. |

## Decisions

### One binding, four tiers, eight slots

- A binding is `{ engine, model, effort }`, where `engine` is `pi` or `claude`. This is the shape `HobkinEngine` already holds for a durable hobkin (`shared/protocol/hobkins.ts`), reused rather than invented: a Pi binding names `provider/id`, a Claude binding names one of Claude Code's aliases (`default`, `opus`, `sonnet`, `haiku`, `fable`).
- `config.json` gains `slots`, one entry per tier with `read` and `write`. A tier with no `slots` entry runs both on its own binding, exactly as today, so no migration is needed and nothing that reads a tier for a run — checks, routines, work runs, a durable hobkin on a tier — changes meaning. Write follows read when it names nothing.
- A tier's own binding stays what a *run* uses, as `tiers` and `claude-code.json` hold it now (`017`, `033`). `slots` is only about the agents an agent starts. Two questions, two answers, no overloading.
- Four tiers by two roles is exactly pi-extended-teams' eight favorite slots, so `teamsTiersOf` (`packages/hobkin/src/cli/teams-tiers.mjs`) becomes the identity map: `fast/read` → `read-collect`, `fast/write` → `write-patch`, `mid` → `read-review`/`write-feature`, `high` → `read-analyze`/`write-system`, `max` → `read-critical`/`write-critical`. The user asked for more choice when spawning, not for more tiers: eight slots under four known names is the smallest vocabulary that can express "reads on Haiku, writes on Sol".
- hobkin's `config.json` stays the truth. Every write to teams' settings puts `model`, `thinking` and, for a Claude binding, `harness` on all eight slots, and leaves every other field of that file alone, which `writeTeamsTiers` already does.
- Claude bindings point at an external harness profile hobkin writes itself, `externalHarnesses["claude-haiku"] = { kind: "claude", args: ["--model", "claude-haiku-5-5"] }`, and deletes when no slot uses it. The user's own profiles — `write-critical` on Opus 5.5 today — are never rewritten; a slot bound to one of them is shown as that profile and left alone.
- The lightbox warns once, in place, when a chosen binding cannot run yet: a Claude slot needs a pi-extended-teams with the process transport (below), and the message names the version. A binding that cannot run is never swapped silently for a Pi model; that is how a user pays for the wrong model without noticing.

### Who starts the child

- pi-extended-teams gains a pane-free transport beside Herdr's: the same rendered prompt, the same `report.json` and `complete.json` artifacts, the same ownership checks, with the CLI spawned as a direct child instead of in a pane. A host that has no panes chooses it; Herdr keeps its own and stays the default there. What the gate becomes: `HERDR_ENV === "1"` is one way to have a transport, no longer the only one.
- Its refusals stay exactly as they are, and the run says them in the same words: completion groups, nested read children, workflow-owned report suppression, a slot with no profile. Those are properties of the external harness, not of Herdr.
- hobkin's Claude Code harness keeps running *runs*: the lead, durable hobkins, checks, routines and work runs. It never runs children, and teams never runs a run. One path per thing, so a fix in the Claude harness cannot half-apply to subagents.
- Order matters and is stated where the user meets it: a teams release with the process transport comes first, hobkin's version pin moves next (`shared/setup/pi-packages.ts`, `pi-extended-teams@2.8.1` today), and only then does a Claude slot run. Until an installed teams has it, the lightbox says so (above) instead of writing a binding that fails at spawn.

### Quota the user can see

- A pairing is worth nothing blind. Pi's Codex windows are already read and kept (`work/subscription.json`, `openWindows`), and that is what a pause is asked on. Claude Code reports no window, and `~/.claude` holds no usage file; its spend can be counted from its own session transcripts (`claudeSessionUsage`) but not turned into a percentage.
- So: a Claude binding does not pretend to a meter. Pi's windows are the only ones that can be read as a percentage, and that is what the pause question uses. A run that hit a provider limit already records `limited: true` on `run_finished`, on either engine; what nobody records is the retry time Claude itself named, nor a window for a provider that publishes none. Those are out of scope below rather than promised here.
- Nothing re-routes a running agent between providers. A run is one binding from start to end (`017` A8 holds), because a mixed transcript cannot say which model earned what, which is the whole point of measuring.

### What a model landed

- The measure is *landing*, taken from events hobkin already writes, with credit made exact rather than inferred:
  - A run has to name the model it ran on, and today nothing does at the run's own level. `run_performance` names a model per *dispatch*, its `runId` being that dispatch's own id, while `run_finished` names the run (`id`, `harnessId`, tokens, status). Measured on this Mac, 2026-12-05: 3,480 finished runs and 5,963 dispatches in thirty days, and **no** run id matches a dispatch id, so every row of the first report read `landed: 0`. So `run_finished` gains `model`, `effort` and `engine` — the binding the run actually used, the same one it was started with, left out rather than guessed when a run has none.
  - `done_merged`, `done_sent_back` and `done_declined` gain the id of the run that produced the change, which is that same `run_finished.id`. Before, they named only `project` and `item`, and several runs of one item exist (discover, look, do, retries), so the run was guessed from time order. Changes from before this change carry no run id and stay uncredited: the report says so above its table instead of showing zeros to be misread.
  - A new fact, `turn_abandoned`, is written when the user ends an agent or quits the app while one of its turns is running, with the run id, model, engine and how long the turn had gone. That is "closing mid talk", recorded at the moment it happens instead of inferred from `turn_finished.status` later. Today 8 interrupted turns sit against 1,376 completed ones, and only the count of `launch_closed` events hints at the rest.
  - A teams child records one `run_performance` fact of its own under an id of its own (`teams:<lifecycle run id>`), with its model parsed from the harness profile's `--model` and `--effort`, its tokens from its transcript, and its outcome from its report. It is never folded into its parent and never enters `ownedHelper`, which carries hobkin's helper custody and cost.
- The score per model is stated as counts and a rate, never a rate alone: `landed`, `sent_back`, `declined`, `abandoned`, `failed`, and `unused` (finished, nothing landed, no user action). `landed / (landed + sent_back + declined + abandoned)` is the rate, and `failed` and `unused` are shown beside it because a model that fails to finish is a different problem from one that finishes and misses.
- Two costs travel with it: median fresh tokens of a run that landed, and the rate above. A model that lands in three attempts is not cheaper than one that lands in one, so attempts are named where they can be measured rather than invented when they cannot.
- The floor is stated in the report itself: under 20 decided runs a model's rate is shown as counts only, with "too few to rate". 89 merges exist in the whole event history, so a percentage over a month of four models would be noise dressed as a finding.
- `hobkin models report [--days 30]` answers locally, from `runtime/events/`: one line per engine, model and effort, with the window it covers. Its population is finished runs, because a landing belongs to a run; a teams child is not a run and never appears as one, so its spend sits with the run that asked for it and its own facts are read through `hobkin telemetry models`. Run ids and dispatch ids are behind `--explain`; the default output fits a terminal. A durable hobkin answers the user from it. No app surface until there is a month of data; then a card, not before.
- Nothing about model-level outcomes is uploaded. The sender's facts (`telemetry/events.mjs`) gain no field and never see a teams child's record. `telemetry/models.mjs` is the local `hobkin telemetry models` view, and it does gain them, because a child on a Claude model is a real dispatch by that model; S6's report reads the same events.

## Out of scope

Choosing a model automatically for a task or a project; live re-routing of a running agent between providers; a Claude-led ⌘N agent whose subagents are Pi's (Claude Code's own subagents are its business, and `046` already leaves them out); per-project tier overrides; hosting or serving a model; raising any provider's quota; a provider's retry time and a window meter for a provider that publishes none (see 'Quota the user can see'); judging a change's quality beyond whether the user kept it.

## Acceptance

- A1. A tier's card shows Reads and Writes, each with its model and thinking level, and changing one leaves the other. A tier with neither runs both on its own model, as every tier does today. A tier's own binding, and therefore what its runs use, is unchanged by a slot edit.
- A2. Confirming writes all eight favorite slots in teams' settings with their model, thinking and harness; a harness, a field or a tier hobkin has no say in stays as the file had it, and the user's own `externalHarnesses` entries are untouched. A slot is reported with whether it can run (`runs: false, needs`) and never silently falls back.
- A3. A slot bound to Claude Code runs its child on that Claude model with no Herdr present and no pane, and the child's report reaches the parent with its model named.
- A4. A Claude slot's refusals keep their exact words: a completion group, a nested read child, workflow report suppression, an unknown slot. None becomes a quiet Pi child.
- A5. A Pi slot still runs in-process on its own model, on any provider Pi reaches, exactly as before, including a model Pi reaches by an API key that Claude Code never sees.
- A6. A slot change never changes the lead's model or a running agent's; the next agent of that slot uses the new binding.
- A7. Every finished run records the model, effort and engine it actually used, and a run that has none is reported as unknown rather than counted under a guess.
- A8. Each `done_merged`, `done_sent_back` and `done_declined` names the run that produced the change, and a report attributes that landing to that run's model.
- A9. Ending an agent or quitting the app mid-turn records exactly one `turn_abandoned`, with the run, model, engine and elapsed turn time; a normal end records none.
- A10. A teams child on either engine records its own performance under an id of its own, so its model, kind, tokens and outcome are readable and reachable by the local dispatch view; it never appears as lander credit for its parent, and a child that never ran records nothing.
- A11. The report shows counts and medians beside every rate, names the window it covers, and shows "too few to rate" under 20 decided runs.
- A12. No model-level outcome leaves this Mac: the uploaded facts are byte-identical to before this change.

## Proof

- A1. `ui/test/tiers-host.test.ts` › "Reads and Writes follow the tier until bound; only an inherited write follows an edited read"
- A2. `packages/hobkin/test/cli-teams-tiers.test.mjs` › "eight slots, with read inherited by write, use profiles for the exact Claude alias and level until no slot uses them"
- A3. check: not yet run, and it cannot be until a pi-extended-teams release carrying the process transport is installed. Then: a Pi lead on a Pi model starts `read-collect` bound to a Claude alias with no `HERDR_ENV` set, no pane appears, and the child's report and its activity row name that model. The transport itself is proven in that repository's own suite (`extensions/agents/external-harness.test.ts`, 214 tests on 2026-12-05).
- A4. check: in pi-extended-teams, `extensions/tools/team-tools.read-agent.test.ts` holds a case for each refusal and passes with `HERDR_ENV` set and unset; only the Herdr gate line was removed.
- A5. check: that repository's in-process read-agent cases (`extensions/tools/team-tools.read-agent.test.ts`, 141 before and after the change) still pass unchanged.
- A6. `host/test/tiers.test.ts` › "the window saves role patches without changing runs; the very next child sees its new favorite"
- A7. `packages/hobkin/test/cli-models-report.test.mjs` › "finished receipts retain actual bindings and omit model-less ones"
- A8. `packages/hobkin/test/cli-event-recording.test.mjs` › "in the Done walk, what the user did with a branch is recorded, and what fails is not"
- A9. `packages/hobkin/test/cli-event-recording.test.mjs` › "user stops record one abandoned turn on either engine and normal finishes record none"
- A10. `packages/hobkin/test/cli-teams-agents.test.mjs` › "a completed external child publishes its own performance only once", and `hobkin telemetry models` over the same events lists it under its own model.
- A11. `packages/hobkin/test/cli-models-report.test.mjs` › "20 distinct decided runs unlock a rate and missing costs are not invented"
- A12. check: `telemetry/events.mjs` and `telemetry/sender.mjs` name neither `run_performance`, `turn_abandoned`, `teamsAgent` nor the run's own binding fields; only local events carry them. Read once on 2026-12-05, and `packages/hobkin/test/cli-telemetry-views.test.mjs` is unchanged.

## Steps

- [x] S1 (A2). hobkin's eight slot bindings: `slots` in `config.json`, `teamsTiersOf` as the identity map, harness profiles hobkin writes and retires, and each slot saying whether it can run yet.
- [x] S2 (A3, A4). A process transport for external harnesses in pi-extended-teams, chosen when no panes exist, with the Herdr gate becoming one available transport and its refusals unchanged.
- [x] S3 (A1). Settings → Models: Reads and Writes per tier, Claude bindings, and the in-place need when a binding cannot run yet.
- [x] S4 (A8, A9, A10). The exact-credit facts: the run id on the three `done_*` events, `turn_abandoned`, and the external child's own `run_performance`.
- [x] S5 (A7, A11, A12). `hobkin models report`: the run's binding on `run_finished`, outcomes joined by the run id, counts and medians, the window, the floor, and `--explain` behind the default.
- [ ] S6 (A3, A5). The live trial, which needs a pi-extended-teams release carrying the process transport: one real piece of work on each pairing of the same two models, read back in the report after a month. The version pin moves only once that install passes.
- [ ] S7 (A6). The end-to-end check on this Mac after that release: a slot changed in Settings → Models reaches the very next child, and the lead and the review tiers are unchanged.
