---
{
  "id": "101-model-routing",
  "title": "Hobkin chooses the model for each job, knowing what is left of every subscription",
  "kind": "work",
  "status": "doing",
  "depends": ["017-model-tiers", "046-teams-layer", "092-model-pairing"],
  "updated": "2026-12-22"
}
---
# Hobkin chooses the model for each job, knowing what is left of every subscription

## Outcome

The user pays for three subscriptions, Claude, OpenAI and Antigravity, and sees at a glance what is left of each. Each of the four tiers holds several models. When Hobkin starts a job it picks the tier and the model itself, knowing what is left of each subscription, how fast it is going, when it resets, and what went wrong with earlier choices. The user's own words, 2026-12-22: "If I have more spare room on Claude and I want to collect, I want to use 10 Haiku models", and "One agent is able enough to decide which thing to do".

This reverses one line of `092-model-pairing`, which left "choosing a model automatically" out of scope. The rest of 092 holds: a run keeps one model from start to end, and a choice that cannot run says so.

## What was true before (measured 2026-12-22)

- The main chat starts its jobs with `hobkin session --tier`. Of its last 114, 52 were High, 48 Mid, 9 Max and 5 Fast, and every one ran on OpenAI, while Claude had 92% of its week left and Gemini nearly all of it.
- The main chat does not load pi-extended-teams, so what that extension tells its lead about choices never reached it. Only a job that runs on Pi loads it.

## Decisions

### Who decides

- The agent that starts the job decides, from facts. There is no automatic mode, no router and no score that picks for it, and no model is called to help it choose.
- The main chat's own model is the user's choice and nothing here touches it.
- A tier's own model is the user's choice too. It does the job when none is named, so Work runs, routines and reviews, which no agent starts by name, run on it.
- A model that cannot start says so. Nothing falls back to another.

### The models of a tier

- Fast, Mid, High and Max. There is no difference between reading and writing jobs any more: the Models window no longer shows Reads and Writes. The bindings an older pi-extended-teams reads are still kept (`017-model-tiers`).
- There is one list, not two kept equal: the `tiers` of pi-extended-teams' settings, which Hobkin reads and writes. A job on Pi that starts helpers of its own sees the same models by the same names.
- The tier's own model is first in the list. Given a model from its list, a tier trades places with it. Given another one, that takes the old one's place.
- A short name picks a model: `carbon`, `sonnet`, `sol`. Two of the same get their full names.
- Hobkin lists only what it can start as written: a Pi model with a level, a Claude Code alias, or an Antigravity model. A profile of another kind stays in the file, unlisted.

### What the agent is told

- One note, with the user's next message, and only when something in it changed: what is left of each subscription and where that is heading, the models of each tier, which of them may stop to ask, and up to three lessons.
- Where it is heading is worked out from the last hours of use and the time to the reset: "at this pace 76% would go unused", or "at this pace it runs out in 17 h and stays locked 3.5 days".
- It is never put in the instructions the providers cache, so telling it costs its own few lines and nothing more. `hobkin tiers models` prints it fresh, for a turn no message started.
- A subscription no tier spends is left out. One that cannot be read is not mentioned, never called full. With API keys alone, the note has the models and no word on subscriptions.

### What became of each choice

- One line for each job that ended: tier, model, subscription, when, tokens, how it ended, and the week left before and after. No title, folder, prompt or answer, and its id is a hash.
- The agent marks a job it starts again with `--replaces`. That and a job that failed are the only judgments kept, so no agent rereads a conversation and no model rates one.
- The lines are kept where pi-extended-teams keeps its own (`pi-extended-teams/choices/`), so each learns from both. They stay on this Mac and are never sent.

### The screen

- Each tier's card in the Models window lists the other models Hobkin can pick. A row opens to its thinking levels and Remove, and Add a model opens the same list as the tier's own model.
- Home keeps the Subscriptions widget, one line a subscription: five hours on the left half, seven days on the right. A bar is green from 50% left, orange under it and red under 20%. The colored part is what is left. Nothing is written under the bars, unless a subscription cannot be read and so has no line. `hobkin usage` says how old a number is. Antigravity also carries Claude and GPT models, in a separate pool. Home and `hobkin usage` show both, as Antigravity Gemini and Antigravity others, whether or not a tier spends them (the user, 2026-12-23: "i want to see the gemini antigravity quota here too, in the dashboard"). A pool Antigravity gives no limits for gets no bar.

### Specialists and delegation updates

- **Settings → Models** switches between **Tiers** and **Specialists**. These are separate lists in the global Teams file. The main conversation keeps its own model. Existing jobs, scheduled work and reviews keep their routes. A lead starts one Pi conversation, not a batch of agents.
- The model picker lists known releases newest first, keeps selected models on top and puts unknown dates last. Each specialty has a preferred model and up to eleven alternatives with individual efforts. A single Pi model leads. Model names in the saved list are unique within their specialty.
- Command+N and iPhone New Agent start the preferred binding. The phone sends only the role and the offer key; a change on the Mac invalidates that choice. No Models settings are exposed on iPhone.
- Use `hobkin session --specialty <id> [--model <name>]` for a local job or add `--keep` for a durable conversation. The main chat may name an alternative when balancing is enabled. On Pi, `spawn_agent` and `spawn_swarm_agents` also take `specialty` instead of `tier`, including authorized read-only helpers. Teams filters incompatible choices before optional quota balancing. A named model never changes to fit an assignment.
- Setup keeps its editable Light, Balanced and Heavy comparison. When the current Mac reports a saved chat model, support for Specialists and no saved team, it also offers **Set up specialists**. This opens the normal editor on a draft; Cancel sends nothing and only Apply saves. A changed connection retires the offer and draft. A saved choice of either mode is respected. Account advice receives only the routing state, not the team's private labels.
- **Upgrade order:** publish and verify the Teams patch first. For new installations, move only the `pi-extended-teams` pin in `shared/setup/pi-packages.ts` to the verified npm version. Existing installations update the package Pi actually loads, not a second copy. Reopen Models: the host checks that package for `hobkinSpecialists: 1` and, for Antigravity, `agy-acp-v1`. No migration or minimum-version guess is needed. If the selected package is older, Tiers still works and disabling Specialists preserves the saved lists.

## Out of scope

- Moving a running agent to another model. Buying credit. Choosing the main chat's model.
- Choosing a model for a Work run, a routine or a review.
- Google's Decisions API: it would send every message to one more service under one more key, and the agent does not need it to choose.

## Acceptance

- A1. Home and `hobkin usage` show what is left of each subscription's windows and when each resets. Home gives each subscription one line, five hours on one half and seven days on the other. One that cannot be read says so, and `hobkin usage` says from when a number is once it is old.
- A2. `hobkin session --tier mid --model carbon` runs the job on that model, also when the tier's own model or the whole tier runs elsewhere. A name the tier has not got is refused with the ones it has.
- A3. The main chat gets the note with a message when it changed, once, and again after its memory of the chat is shortened.
- A4. With API keys alone the note names the models and says nothing of subscriptions.
- A5. A job that ended leaves one line with no title, folder or text in it, and one started again with `--replaces` marks the first.
- A6. The user adds, changes and removes a tier's models in the Models window, and pi-extended-teams offers the same ones.
- A7. Choosing another own model for a tier keeps it first in the list and loses none of the others.

## Proof

- A1. `packages/hobkin/test/cli-plan-usage.test.mjs` › "Home gets one line a subscription, its five hours beside its week", › "a bar on Home is green from half left, orange under it and red under a fifth" and › "Home names both Antigravity pools, each with its own numbers, whatever the tiers use"; `ui/test/home-board.test.ts` › "a gauges widget draws one line a row, with a bar and its words for each column"
- A2. `host/test/session-engine.test.mjs` › "each job runs on the model of its tier the agent named, whatever engine the tier itself is sent to, and the choice is kept"; `packages/hobkin/test/cli-session.test.mjs` › "a job names one of its tier's models, and the running Hobkin gets exactly that one"
- A3. `packages/hobkin/test/cli-prompt-parts.test.mjs`
- A4. `packages/hobkin/test/cli-agent-choices.test.mjs` › "an answer that pays by API key gets the models and no word on subscriptions, and nothing to choose is no note"
- A5. `host/test/session-engine.test.mjs` › "each job runs on the model of its tier the agent named, whatever engine the tier itself is sent to, and the choice is kept"
- A6. `host/test/tiers.test.ts` › "the models a tier offers are saved beside its own, and Antigravity ones need a package that runs them"; `ui/test/tier-models.test.ts` › "a list is saved when it changed, or when the own model it starts with did"
- A7. `packages/hobkin/test/cli-tier-models.test.mjs` › "while Hobkin runs, the first model of a list stays the tier's own"

## Steps

- [x] S1 (A1). `hobkin usage` and the Home widget.
- [x] S2 (A2, A5). Several models in each tier, named by the agent, and the line each choice leaves.
- [x] S3 (A3, A4). The note, and `hobkin tiers models`.
- [x] S4 (A6, A7). The Models window.
- [ ] S5 (A5). A day of real use: how the jobs spread over the subscriptions, and how many were started again, against the 114 jobs above.
