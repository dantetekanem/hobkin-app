---
{
  "id": "083-context-meter",
  "title": "Every agent's context meter beside End, with how it compacts",
  "kind": "work",
  "status": "doing",
  "depends": ["034-durable-hobkins", "054-working-line"],
  "updated": "2026-11-30"
}
---
# Every agent's context meter beside End, with how it compacts

## Outcome

A durable hobkin's page and the page of an agent hobkin started show how full the agent's context is, beside End, the way Pi's footer does: `45.2%/272k (auto)`. It grows as the agent works, warns as the window fills, says when the agent compacts, and a card on it tells how that agent's engine compacts by itself.

## Decisions

### The user's words

- 2026-11-30: "i want to add token consumption/max in a durable/spawned agent, like pi does, so I can follow. should show near the end shortcut to track. and auto compaction and how it works".

### What the meter says

- It mirrors Pi's footer (`FooterComponent` in pi-coding-agent 1.6.0): the share of the model's window the context holds, to one decimal, then `/`, the window in Pi's token format (`formatTokens`: `812`, `1.2k`, `272k`, `1.0M`), then ` (auto)` while the engine compacts by itself. `45.2%/272k (auto)`.
- After a compaction the share is unknown until the next reply, and it reads `?/272k (auto)`, as Pi's does.
- While the agent compacts it reads `Compacting…`.
- Without a window yet (Claude Code gives its window when a turn ends), it reads the tokens alone: `123k (auto)`. A durable hobkin's turn shows its last turn's window until then, when both are the same engine's.
- Its tone is Pi's: plain up to 70%, a warning above 70% and trouble above 90%.
- Its card, on hover or focus, says how many tokens the context holds of the window, and how auto compaction works for that agent's engine:
  - Pi compacts once the context holds more than its window less its reserve (`compaction.reserveTokens`, 16,384 by default), between model calls: the model summarizes the older conversation and the newest `keepRecentTokens` (20,000 by default) stay as they are. A reply the model refuses as too long compacts it too, and the turn tries once more.
  - Claude Code compacts by itself as its window fills: it summarizes the conversation so far and carries on from the summary.
  - With auto compaction off, the card says so and where it is turned on.

### Where it comes from

- A Pi run: its own Pi over RPC. `get_session_stats` gives `contextUsage`, the number Pi's footer reads, asked when the turn starts, after each reply and after each compaction, one ask at a time. `get_state` gives `autoCompactionEnabled`. The reserve and the kept tokens come from Pi's settings for the run's folder and model (`SettingsManager.getCompactionSettings`), read only.
- A Claude Code run: its stream. The tokens are the latest reply's input, cache reads, cache writes and output. The window is the turn result's `modelUsage[model].contextWindow`. A `status` record of `compacting` starts a compaction and a `compact_boundary` record ends it, after which the tokens are unknown until the next reply. Auto is Claude Code's `autoCompactEnabled`, on unless its config turns it off or `DISABLE_AUTO_COMPACT` or `DISABLE_COMPACT` is set.
- A reading is `{ engine, tokens, window, auto, compacting?, compactAt?, keepRecent? }` (`shared/protocol/context.ts`). Each engine's harness sends it as a `hobkin_context` event among the run's own, and the runtime keeps the latest by run.
- On the wire: `contexts`, by run id, for working runs, published with the activity. A run that ended or waits keeps its last reading as `context` on its row, and a durable hobkin keeps its last turn's as `context` on its summary, which a restart does not lose.
- A host or a runtime older than this sends none, and the page shows what it shows today.

### Where it shows

- On the agent's page, left of End ⌃X, in the header a durable hobkin and a run share (`PageHeader`). While its turn runs, a durable hobkin's meter is its turn's reading, and between turns its last turn's.

## Out of scope

- The main chat. hobkin compacts it on its own schedule (`compaction.mjs`), and its status row stays as it is.
- Token totals, cache rates and cost, which Pi's footer also shows.
- Changing compaction settings or compacting by hand from the window.

## Acceptance

- A1. A Pi run's reading is Pi's own `contextUsage`: at its turn's start, after each reply and after each compaction, with `compacting` while one runs, `auto` from Pi's state, and `compactAt` and `keepRecent` from Pi's compaction settings. Its result keeps the last reading. A stats answer for another session, or none, changes nothing and fails nothing.
- A2. A Claude Code run's reading has the latest reply's tokens, the window from the turn's result for its model, `compacting` from a `compacting` status until the compaction boundary, unknown tokens after the boundary until the next reply, and `auto` from Claude Code's setting. Its result keeps the last reading.
- A3. While a run works, the snapshot carries its reading under `contexts`, by run id, and none once it no longer runs. A finished or waiting run's row carries its last reading as `context`, and a durable hobkin's summary carries its last turn's.
- A4. A reading reads as Pi's footer: `45.2%/272k (auto)`, `?/272k (auto)` after a compaction, `Compacting…`, `123k (auto)` with no window, plain to 70%, a warning above 70% and trouble above 90%. Its card says the tokens held of the window and how its engine compacts by itself, or that it does not.
- A5. A durable hobkin's page and a run's page show the meter left of End, and its card on hover or focus. With no reading the header is as it was.

## Proof

- A1. `packages/hobkin/test/cli-context-meter.test.mjs`, every test in it; `packages/hobkin/test/cli-harnesses.test.mjs` › "a Pi run reads its context as Pi's footer does, and its result keeps the last reading".
- A2. `host/test/claude-code-stream.test.ts` › "Claude's stream reads its context: each reply's tokens, the window from its result and each compaction"; `host/test/claude-code-harness.test.ts` › "a finished run reports its text, cost and tokens, and records its usage" and › "Claude Code compacts by itself unless its environment or its config turns it off".
- A3. `packages/hobkin/test/cli-context-meter.test.mjs` › "the runtime keeps each working run's reading and lets it go when the run stops"; `packages/hobkin/test/cli-hobkins.test.mjs` › "a durable hobkin keeps its last turn's context reading, and its turn's reading is live while it works"; `packages/hobkin/test/cli-run-waits.test.mjs` › "a waiting run's row keeps how full its context was when it went to wait".
- A4. `shared/test/context.test.ts`, every test in it.
- A5. check: a durable hobkin's page in the live window shows the meter left of End, and its card on hover. Seen 2026-11-30 only as a still render (server markup with the live dev server's CSS, through QuickLook): every state of the meter, light and dark, in the split, and the card.

## Steps

- [x] S1 (A4). The reading and its words in `shared/protocol/context.ts`.
- [x] S2 (A1). Pi's reading in the runtime and the Pi harness. Each turn now asks Pi for its stats at its start and after each reply, so the kept-process tests count reads in a row as one.
- [x] S3 (A2). Claude Code's reading in its stream and harness.
- [x] S4 (A3). The runtime keeps and publishes readings, and runs and durable hobkins keep their last.
- [ ] S5 (A5). The meter and its card in the page header. Built and seen as a still render; the live window shows it once hobkin restarts and loads the new runtime.
