---
{
  "id": "101-model-routing",
  "title": "Automatic model choice: the subscription with room to spare, and the model that does the job well",
  "kind": "work",
  "status": "draft",
  "depends": ["017-model-tiers", "046-teams-layer", "092-model-pairing"],
  "updated": "2026-12-22"
}
---
# Automatic model choice: the subscription with room to spare, and the model that does the job well

## Outcome

The user pays for three subscriptions, Claude, OpenAI and Antigravity, and sees at a glance what is left of each. When an agent starts another agent it says how hard the job is, never which model. hobkin picks the model from the subscriptions with room to spare, and learns from how the user reacts which models do each kind of job well. The user's words, 2026-12-22: "If I have more spare room on Claude and I want to collect, I want to use 10 Haiku models", and the levels change "not only by quota, but also by capability".

This reverses one line of `092-model-pairing`, which left "choosing a model automatically" out of scope. The rest of 092 holds: a run keeps one model from start to end, and a choice that cannot run says so.

## What is true today (measured 2026-12-22)

- Agents run on Pi, and all eight teams slots use OpenAI models there. Claude had 92% of its week left with two days to its reset. OpenAI had 65% left with four days to go. Gemini had under 1%.
- Claude cannot run a subagent inside hobkin. The process transport that 092 S2 marks done is on `feat/process-transport` in pi-extended-teams (5fbc7f2). It is in neither `main`, release 2.9.0 nor the checkout Pi loads (`native-agy-delegation`), which still refuses without Herdr.
- Native Antigravity slots work, on `native-agy-delegation` only.
- `hobkin models report --days 45` credits 1 landing in all, with 113 decisions it cannot credit to a run. Landings alone cannot rank models.

## Decisions

### What is left

- `hobkin usage` is the one reader. Home's widget, the picker and pi-extended-teams all read it, so they never disagree.
- Claude comes from the report Claude Code attaches to `/usage`, Antigravity from `agy usage --json`. Neither spends tokens. OpenAI comes from the last reply a job saw in Pi, because it has no free way to ask, so its age is shown.
- A subscription that cannot be read is unknown, never full.

### Levels

- Four levels, with hobkin's names everywhere: Fast, Mid, High, Max. An agent asks for a level and says whether the job reads or writes. The eight slot names stay accepted as aliases, so no prompt breaks.
- Only Max may start other agents, and only for a job that writes.
- Each level is a pool with one model per subscription. The first pools, which the user can change:

| Level | OpenAI, on Pi | Claude | Antigravity |
| --- | --- | --- | --- |
| Fast | GPT-6 Luna | Haiku 5.5 | Gemini Helium |
| Mid | GPT-6.2 Sol | Sonnet 5.6 | Gemini Carbon |
| High | GPT-6.3 Astra, high | Opus 5.6, high | Gemini Neon, high |
| Max | GPT-6.3 Astra, max | Opus 5.6, max | Gemini Neon, xhigh |

### The pick

1. Leave out a model that cannot run here, and a subscription with under 10% left in any window. The rest of that subscription is the user's own chat.
2. Prefer the subscription with the most to lose: the share of its week left, minus the share of the week's time left. On 2026-12-22 that is Claude +64, OpenAI +3.
3. Move a model down for a level where its ratings are clearly worse than the others', with at least 20 ratings each. Until then ratings are shown and change nothing.
4. A batch is spread as it starts: each agent placed counts against its subscription before the next is picked.
5. With nothing left to pick, use the level's OpenAI model on Pi and say so in the agent's row.

Every pick records why, in one sentence, and the agent's row shows it.

### Ratings without asking

- A turn is rated from what the user does next. Free signals come first: a commit kept, work sent back, a turn stopped, the same thing asked again.
- The user's next message is then read by Gemini Decision 2 through the Decisions API. It returns probabilities, not text: did the user accept the work, are they correcting it, are they more frustrated than before, or is this a new subject. A new subject after a finished job counts as good. Rising frustration counts as bad.
- The user's mood rates the agent they talk to, not the agents under it. A subagent is rated by what its lead did with the report: used it, asked again, or redid it at a higher level.
- A low-confidence answer is dropped. `/feedback`, when the user gives it, outranks every automatic rating.
- It sends the user's message and the end of the reply before it to Google, with secrets removed, under a Gemini API key. It is off until the user turns it on. Off, the free signals still work.

### The screen

- Models opens on one sentence and one switch: "Automatic. Fast jobs go to Claude Haiku: 92% of its week is left and it resets Thursday."
- Under it, the three subscriptions with what is left, then four rows, one for each level, with the model it would pick now. Opening a row shows its pool: turn a model off, or pin one.
- The user can also just say it: "use Gemini for collecting today" pins it until midnight.
- Reads, Writes, thinking levels and review roles move under Advanced.

## Out of scope

- Moving a running agent to another model. Buying credit. Choosing the main chat's model.

## Acceptance

- A1. Home and `hobkin usage` show what is left of each subscription's windows and when each resets. One that cannot be read says so, and one whose numbers are old says from when.
- A2. A Pi agent in hobkin starts a Fast job on Claude Haiku with no Herdr, and its report comes back naming that model.
- A3. With Claude at 92% and OpenAI at 65%, ten Fast jobs start on Haiku. With Claude under 10%, none does.
- A4. An unreadable subscription is never picked for its room.
- A5. Each agent's row says which model it runs on and why.
- A6. A finished turn followed by a new subject is rated good, and one followed by a frustrated correction bad, on a set of the user's own past conversations labelled by hand.
- A7. With ratings off, nothing is sent to Google.
- A8. The user changes a level's pool or pins a model without opening Advanced.

## Proof

- A1. `packages/hobkin/test/cli-plan-usage.test.mjs` › "Home gets one bar a window of what is left, low ones toned, and a plan it cannot read said under them"
- A2. check: not run. Needs S2.

## Steps

- [x] S1 (A1). `hobkin usage` and the Home widget.
- [ ] S2 (A2). Bring `feat/process-transport` and `native-agy-delegation` onto pi-extended-teams 2.9.0.
- [ ] S3 (A3, A4, A5). Pools and the pick, in pi-extended-teams, with the TLA+ model of placing a batch.
- [ ] S4 (A5, A8). The Models screen.
- [ ] S5 (A6, A7). Ratings: free signals first, then the Decisions API, checked against the labelled set before it may move a model.

## Open questions

- May each message the user sends to an agent go to Google for rating? No page read on 2026-12-22 says whether the free tier trains on what it is sent.
