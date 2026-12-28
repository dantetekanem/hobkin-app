---
{
  "id": "083-context-meter",
  "title": "Every agent's context meter beside End, with how it compacts",
  "kind": "work",
  "status": "doing",
  "depends": ["034-durable-hobkins", "054-working-line"],
  "updated": "2026-12-27"
}
---
# Every agent's context meter beside End, with how it compacts

## Outcome

A durable Hobkin's page and the page of an agent Hobkin started show how full the agent's context is, beside End, the way Pi's footer does: `45.2%/272k`. It grows as the agent works, warns as the window fills, says when the agent compacts, and its original gauge and reading open a usage bar on hover or keyboard focus.

## Decisions

### The user's words

- 2026-11-30: "i want to add token consumption/max in a durable/spawned agent, like pi does, so I can follow. should show near the end shortcut to track. and auto compaction and how it works".
- 2026-12-03: "why some agents have the claude 1mi and others doenst? why we dont memorize/learn from this and keep that 1m for all other sessions? so we at least start with a base and we can modify later when detect".

### What the meter says

- It mirrors Pi's footer (`FooterComponent` in pi-coding-agent 1.6.0): the share of the model's window the context holds, then `/` and the window size. Percentages and compact token counts show at most one decimal, never a trailing `.0` (`812`, `1.2k`, `272k`, `1M`). The hover uses the same units: `643.7k / 1M tokens`. `45.2%/272k`. An orange line inside the hover bar marks the automatic compaction threshold if the engine reports it and auto-compaction is enabled.
- After a compaction the share is unknown until the next reply, and it reads `?/272k`, as Pi's does.
- While the agent compacts it reads `Compacting…`.
- Without a window yet (Claude Code gives its window when a turn ends), it reads the tokens alone: `123k`. A durable Hobkin's turn shows its last turn's window until then, when both are the same engine's.
- A Claude Code session on a model that reported a window in an earlier session shows that window until it reports its own. The hover card shows the reading and bar without a separate message about the earlier session. Only with none remembered does it read the tokens alone.
- Its tone is Pi's: plain up to 70%, a warning above 70% and trouble above 90%.
- The bar fills as tokens are used and falls when compaction frees space. A trailing edge shows the change; reduced motion shows the reading immediately. The header keeps its gauge and text; its hover or focus card shows the usage bar instead of the explanation.

### Where it comes from

- A Pi run: its own Pi over RPC. `get_session_stats` gives `contextUsage`, the number Pi's footer reads, asked when the turn starts, after each reply and after each compaction, one ask at a time. `get_state` gives `autoCompactionEnabled`. The reserve and the kept tokens come from Pi's settings for the run's folder and model (`SettingsManager.getCompactionSettings`), read only.
- A Claude Code run: its stream. The tokens are the latest reply's input, cache reads, cache writes and output. The window is the turn result's `modelUsage[model].contextWindow`. Until that result, the host gives the window its model last reported, marked `windowRemembered`. It keeps each model's last window by the model the session's `init` names (`claude-opus-4-6[1m]` apart from `claude-opus-4-6`) in `<data root>/client/context-windows.json`, so a restart keeps them. A `status` record of `compacting` starts a compaction and a `compact_boundary` record ends it, after which the tokens are unknown until the next reply. Auto is Claude Code's `autoCompactEnabled`, on unless its config turns it off or `DISABLE_AUTO_COMPACT` or `DISABLE_COMPACT` is set.
- The popup also shows the engine’s estimated session cost in USD: `get_session_stats.cost` for Pi and `total_cost_usd` when Claude Code reports a result. It appears to the right of the token count on the same line, e.g. `~$14.20`. Older readings use the saved cumulative estimate for the same session; when none is known, only the token count appears. The compact header stays unchanged.
- A reading is `{ engine, tokens, window, auto, compacting?, compactAt?, keepRecent?, windowRemembered?, sessionCostUsd? }` (`shared/protocol/context.ts`). Each engine's harness sends it as a `hobkin_context` event among the run's own, and the runtime keeps the latest by run.
- On the wire: `contexts`, by run id, for working runs, published with the activity. A run that ended or waits keeps its last reading as `context` on its row, and a durable Hobkin keeps its last turn's as `context` on its summary, which a restart does not lose.
- A host or a runtime older than this sends none, and the page shows what it shows today.

### Where it shows

- On the agent's page, left of End ⌃X, in the header a durable Hobkin and a run share (`PageHeader`). While its turn runs, a durable Hobkin's meter is its turn's reading, and between turns its last turn's.

## Out of scope

- The main chat. Hobkin compacts it on its own schedule (`compaction.mjs`), and its status row stays as it is.
- Token totals and cache rates, which Pi's footer also shows.
- Changing compaction settings or compacting by hand from the window.

## Acceptance

- A1. A Pi run's reading is Pi's own `contextUsage`: at its turn's start, after each reply and after each compaction, with `compacting` while one runs, `auto` from Pi's state, and `compactAt` and `keepRecent` from Pi's compaction settings. The end event clears the indicator immediately, even if the stats refresh fails. Success clears the old count and invalidates outstanding reads; cancellation or failure keeps the last count. A finished turn never saves a live indicator. A stats answer for another session, or none, changes nothing and fails nothing.
- A2. A Claude Code run's reading has the latest reply's tokens, the window from the turn's result for its model, `compacting` from a `compacting` status until the compaction boundary, unknown tokens after the boundary until the next reply, and `auto` from Claude Code's setting. Its result keeps the last reading.
- A3. While a run works, the snapshot carries its reading under `contexts`, by run id, and none once it no longer runs. A finished or waiting run's row carries its last reading as `context`, and a durable Hobkin's summary carries its last turn's.
- A4. A reading reads as Pi's footer: `45.2%/272k`, `?/272k` after a compaction, `Compacting…`, `123k` with no window, plain to 70%, a warning above 70% and trouble above 90%. The bar shows the fraction used, capped at full. An unknown count does not show a measured fill.
- A5. A durable Hobkin's page and a run's page show the meter left of End, and its bar only inside the hover or focus card. With no reading the header is as it was.
- A6. A Claude Code session on a model an earlier session reported a window for, before a restart too, reads that window marked as remembered until its own result gives one, which replaces it and is remembered for the next session. With none remembered it reads as before.

## Proof

- A1. `_specs/tla/durable/PiContextMeter.tla` models compaction events racing with stats reads and turn completion. `packages/hobkin/test/cli-context-meter.test.mjs`, every test in it; `packages/hobkin/test/cli-harnesses.test.mjs` › "a Pi run reads its context as Pi's footer does, and its result keeps the last reading".
- A2. `host/test/claude-code-stream.test.ts` › "Claude's stream reads its context: each reply's tokens, the window from its result and each compaction"; `host/test/claude-code-harness.test.ts` › "a finished run reports its text, cost and tokens, and records its usage" and › "Claude Code compacts by itself unless its environment or its config turns it off".
- A3. `packages/hobkin/test/cli-context-meter.test.mjs` › "the runtime keeps each working run's reading and lets it go when the run stops"; `packages/hobkin/test/cli-hobkins.test.mjs` › "a durable Hobkin keeps its last turn's context reading, and its turn's reading is live while it works"; `packages/hobkin/test/cli-run-waits.test.mjs` › "a waiting run's row keeps how full its context was when it went to wait".
- A4. `shared/test/context.test.ts`, every test in it.
- A5. check: a durable Hobkin's page in the live window shows the meter left of End, and its card on hover. Seen 2026-11-30 only as a still render (server markup with the live dev server's CSS, through QuickLook): every state of the meter, light and dark, in the split, and the card.
- A6. `host/test/claude-code-context-windows.test.ts` › "a session reads the window the last session on its model reported until it reports its own, which a restart remembers"; `host/test/claude-code-harness.test.ts` › "until its result gives its own window, a run reads the one the last session on its model reported".

## Steps

- [x] S1 (A4). The reading and its words in `shared/protocol/context.ts`.
- [x] S2 (A1). Pi's reading in the runtime and the Pi harness. Each turn now asks Pi for its stats at its start and after each reply, so the kept-process tests count reads in a row as one.
- [x] S3 (A2). Claude Code's reading in its stream and harness.
- [x] S4 (A3). The runtime keeps and publishes readings, and runs and durable Hobkins keep their last.
- [ ] S5 (A5). Check the usage bar and its hover and focus treatment in the live page header.
- [x] S6 (A6). The host remembers each model's last window, and a Claude Code session reads it until it reports its own.
