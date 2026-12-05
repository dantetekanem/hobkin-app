---
{
  "id": "046-teams-layer",
  "title": "Seeing a run's pi-extended-teams agents",
  "kind": "work",
  "status": "doing",
  "depends": ["010-routines", "021-agent-rendering", "034-durable-hobkins", "038-resources"],
  "updated": "2026-12-05"
}
---
# Seeing a run's pi-extended-teams agents

## Outcome

A durable hobkin's turn or a routine run runs in its own Pi process, and the agent in it can start agents of its own with pi-extended-teams. The user sees those agents on the agent's page as pi-extended-teams shows them under Pi's editor: under the input, one row each with its name, the model and level it runs on, its tier, how long it has been out, what its context holds and what it is doing, running ones first. Down from the empty input opens a navigator floating over the page that shows, read only, what each was asked, its last steps and the messages between it and the run. hobkin only shows them. It never starts, stops, messages or owns them, and they never count as hobkin's helpers. A Claude Code run's own subagents, the ones its Agent tool starts, show there the same way (2026-12-05).

## Decisions

### What it is

- The user, 2026-11-15: "i also need to see the agents running from a durable/routine agent screen", and then "i want it to support pi-extended-teams, as a visual layer". Asked how far it goes: "hobkin (app) doesnt but the agent can do everything, as pi does".
- Display only in the app. The agent's own use of pi-extended-teams is unchanged and unrestricted: inside a run it keeps every tool and behavior it has in the user's own Pi (`spawn_agent`, `spawn_swarm_agents`, `send_message`, `read_inbox`, `get_agent_status`, stopping or waiting for its agents, and the rest). Nothing here filters, wraps, blocks or limits them. The layer only reads what the run's process already sends hobkin and what teams already writes to disk.
- It shows agents only for a run that loads pi-extended-teams. `038-resources` decides what loads. The main chat loads nothing of Pi's. A Claude Code run has no Pi: its own subagents show instead (see "Claude Code's own subagents").
- Any run on an agent's screen gets the rows, so a delegated job or a Work run that starts teams agents shows them too.

### Kept apart from hobkin's helpers

- hobkin commit `398b3f2` (2026-11-12) removed `SpawnedAgents`, an earlier tracker of teams agents. It keyed each agent by name alone, so a report from any agent with that name finished the row and a reused name took over another agent's row. It read only the parent's stream, so it could not see a teams agent's own children. When the run ended it marked every agent still out `stopped`, which was a guess. And it published its rows as `jobChildren` and `mainChildren`, the fields hobkin's own helpers now use for their exact lifecycle, custody, Force stop and budget (`OwnedActivity` in `src/cli/job-activity.mjs`; the plan for that change said the display "must not become another execution/authority registry").
- This layer does not bring that back. Teams agents travel in their own field, `teamsAgents`, with a shape of their own (`shared/protocol/teams.ts`). They never enter `jobChildren`, `mainChildren`, `stopControls`, Force, helper counts, budgets or custody, and no code that decides what to stop or charge reads `teamsAgents`.
- A name alone never identifies an agent (see "Matching"). hobkin says an agent finished, failed or is still running only when teams' files or the run's own events say so. Otherwise it says the agent's state is unknown.

### What is read, and from where

- Always available: the run's own Pi events, which hobkin already receives for the run's activity (`observeActivity` in `src/cli/application.mjs`). They give each `spawn_agent` and `spawn_swarm_agents` call with its arguments (each agent's name, what it was asked, its model slot) and its result (queued or started, failed with why, and `details.session`, the run's teams session `session-<Pi session id>`), each `send_message` the run sent an agent, and the `pi-extended-teams-report` and `pi-extended-teams-wake` messages that reached the run.
- When they exist, teams' own files for that session, in `~/.pi/teams/session-<Pi session id>/` (pi-extended-teams 2.7.1, `src/utils/paths.ts`):
  - `config.json`: the team's name and `leadSessionId`, and its members while they run, each with its prompt, `joinedAt` and `lifecycleRunId`.
  - `lead-session.json`: the lead's `sessionId`.
  - `reports.json`: each run that reported, with its status, `startedAt`, `createdAt`, summary and `result.runId`.
  - `runtime/<name>.json`: a running agent's phase (`currentAction`), its tool, its heartbeat and what it last said it is doing (`latestProgress`, kept to 200 characters).
  - `inboxes/<name>.json` and `inboxes/team-lead.json`: the messages between the run and each agent, with the run ids they were sent to and from.
  - `agent-sessions/<name>/<run id>/*.jsonl`: the agent's own Pi session, which teams keeps for a day (`PRIVATE_AGENT_SESSION_RETENTION_MS`). Its last response that measured anything gives the tokens its context held, as Pi's own footer counts them (`calculateContextTokens`: the total, or else input, output and cache reads and writes). A response cut short or failed measured nothing.
- Plain reads only. hobkin takes none of teams' locks, writes nothing in its folders, calls none of its tools and sends it no event. A missing, unreadable or malformed file is skipped. A JSON file over 8 MB is not read, and of a session file only its last 256 KB is read.
- The folder is the one teams writes: `.pi/teams` in the home of the user hobkin runs as. Tests give the reader a folder of their own and never read `~/.pi`.
- Reads happen at most every 2 seconds: while a run that named the session is running, once more after it ends, and after that only while teams still lists one of its agents as running with a fresh heartbeat (a durable hobkin's process outlives its turn). An idle hobkin reads nothing. A file is parsed again only when its size or time changed.

### Matching, never by name alone

- teams' files belong to a run only through the session the run's own spawn result named. The folder counts when its `config.json` has that name and its `leadSessionId` is the session's id, and its `lead-session.json` has the same `sessionId`. teams calls a Pi with no session id `session-local-session`, which many processes could share, so that folder is never read.
- Within the session, a record of teams belongs to a row when it has the row's name and started at or after the row's spawn call began (with 2 seconds' slack), and is the earliest such record. teams keeps one run of a name alive at a time in a session, and spawning a name again ends the run it had (`spawnTeammate`, `extensions/tools/team-tools.ts`), so this finds the run that call started. An agent spawned in an earlier turn of the same durable hobkin is therefore not listed again under a later turn.
- A report or a wake in the run's own events ends the newest row in that run that is still out with that name, or with that completion group. Only the run's own Pi process sends those to it.

### What a row shows

- Changed on 2026-11-27, the user's words: "i dont like the agents in a durable or temp new agent running in the top as a pill to open and see more. this is based on pi-extended-teams and i want it to behave the exactly same way, behind the input, showing a quick status update, tokens used, how long is running, if press down i can see more in the screen like floating, etc. same thing, not the pill". Until then the agents were a pill under the header with a list one click away, and a sheet for one agent.
- Under the agent's input, as pi-extended-teams' activity widget under Pi's editor (`ui/src/features/teams/SubagentActivity.tsx`): a heading, "Agent activity" with how many are active, failed, unknown and done, and "↓ navigate" at its right, then one row each. A row: its face, its name in its face's color, what it is doing (its own words while it runs, else the first line of what it was asked, else its phase or tool, else how it stands with its report's summary; only its own words read in the text color, at 50%), then chips at the right, each with its icon, as the GitHub page draws a stack's layer: the model's own id and level ("gpt-6-luna · xhigh"), its tier (a magnifier for a read tier, a pencil for a write tier), how long it has been out ("38s", "1m05s", "1h05m") or how long it ran once it ended, and what its context holds with its share of the model's window when the window knows its size ("26k · 10%", orange from 75% and red from 90%, where pi-extended-teams warns). Each kind of chip has a column of its own, as wide as its widest chip down the list; each chip is as wide as its words and keeps to its column's right edge, and a column no row has anything for takes no room, so the chips line up at the right and the text keeps the rest (the user, 2026-11-27: "the badges should align (they in the right, text in the left), and they should not have useless gap, like in seconds"). The names share a column as wide as the longest. On a narrow page the model and the tier give way first. Its hover has the rest: what it was asked and when it started and ended.
- Changed again on 2026-11-27, once the user saw it live: "there is too much space in the bottom, no right gap between each, too close, i want real icons like github integration users for stack". Until then a row was one line of words joined by "·" on tree branches, with a dot for its standing, and an empty status line under the rows.
- hobkin's own helpers share the list, as they shared the header's lines: their name, model, level and tier, and how they stand. hobkin measures no helper's tokens and keeps no times for an owned helper, so those parts are left out.
- Statuses: `queued`; `running`, with teams' phase or tool when its runtime file has one; `done`, it reported, which does not say whether the work is right; `failed`, it could not start or it reported a failure; `unknown`, no report was seen and either the run has ended or teams no longer lists it, so hobkin cannot tell how it ended.
- Running first, then queued, then unknown, then failed and done. Within each, teams agents before helpers, each in the order they were spawned.
- The list is the live roster: running and queued teams agents, plus running, queued and cancelling helpers. Reported, failed, stopped and unknown agents leave; their reports remain in the conversation.
- The open navigator follows the same roster. If the selected agent leaves it shows the first remaining agent; with none left it closes.
- Ten rows at most, then "… N more agents"; the navigator lists every one.
- At most 24 rows for a run. hobkin keeps the rows of the 20 runs that ended last, so a finished run's screen and a waiting durable hobkin's page still show theirs until hobkin restarts.

### The navigator

- Down from the empty input, or a click on a row, opens that agent's details above the list. The list remains the same grid below the input: opening or closing details does not change row or chip coordinates. The body uses 95% of the right pane's width and the available height above the list. With more than ten agents, the list scrolls in place. Details show the task, report, steps and messages that hobkin can read.
- Its steps keep only what hobkin keeps of any agent (`JobActivity`): its words and each tool call with its input and output, cut short. Never its thinking or a tool's details.
- Keys, as pi-extended-teams' own: Down and Up walk the agents, Up from the first and Escape close it with the keyboard back where it was, Left and Right go round, Page Up and Page Down scroll what it did, Home goes to its top and End follows the newest again. It follows the newest until the user scrolls up.
- No input and no stop or send control: pi-extended-teams' `m`, `i` and `x` reach an agent, which hobkin never does (see "Out of scope").
- With no agents, Down in the input does what it did before.

### A report in the conversation

- When one of the agent's teams agents reports, the agent's conversation shows one row for it where it arrived: a message icon, the agent's name, "reported" or "failed", and the report's summary. A click opens the whole report under it as Markdown, and Control+O opens it with every other block. The user, 2026-11-27: "when an agent finishes, a message should be rendered in the main screen with the handoff/feedback/whatever, so i can click and expand as well". Until then the report showed as if the agent had said it, in full.
- hobkin keeps it as a step of its own (`agent_report`, `src/cli/job-activity.mjs`): who sent it, whether it went well and its summary as its input, the report as its output, cut as any output is. A turn read back from its saved session gets the same row, since the same reducer reads it.
- Agents spawned as one group (a completion group) come back in one hidden message, the group's index, and send no report of their own. Each member it says finished gets its own row from it, once, however often the group wakes, and none while it is still out. Opening one reads its whole report from the file teams keeps it in, `~/.pi/agent/reports/<session>/<file>`, through the host's `teams.report`, which takes only a session folder's name and a report file's name; a report kept anywhere else names no file and opens to its summary. Added on 2026-11-27, the user's words, after a group of four finished with no row: "i need a message for every time the agent finishes".

### Where it shows

- Every agent's page has it under its input: a durable hobkin's and a run's. While the rows are there, the input's empty status line takes no room under them. hobkin's mind has no input of its own (the chat is its input), so its agents show at the page's foot, opened by a click. The header's lines keep the tasks, schedules and loaded skills (`AgentLines.tsx`).
- A durable hobkin's rows read every turn whose run hobkin still holds.
- A spawn call is a step, so a run with teams agents always shows its exchange too.

### On the wire

- `teamsAgents` in hobkin's snapshot: for each run that has any, its rows, by run id. It travels whole, as `jobChildren` does, and the host passes it on as it passes any key it does not hold back (`toWire`, `host/src/state-sync.ts`).
- The reader never fails a run, a refresh or the snapshot. Every read and every event it takes is caught, and on an error the rows stay as they were.

### Claude Code's own subagents

- The user, 2026-12-05, after hearing that a Claude Code run's subagents showed only as one step each in its feed: "can we support the display showing activities as it does for pi-extended-teams? should be a wrapper with visual display".
- A wrapper, `ClaudeAgents` (`src/cli/claude-agents.mjs`), turns what the host's Claude stream says of each subagent into rows of the teams agents' own shape, so the rows under the input and the navigator draw them unchanged. They travel in `teamsAgents` under the run's id, with `from: 'claude'`. Like teams agents, they never enter `jobChildren`, stop controls or budgets, and hobkin never starts, stops or messages them.
- What the stream gives (`host/src/claude-code/stream.ts`): each Agent call as `subagent_start`, with its description as the row's name, its prompt as what it was asked, its subagent type in the tier's place, and the model and effort the call named; the subagent's own records, which Claude Code prints whole under the call's id (`parent_tool_use_id`), as Pi-shaped events of its own (`subagent_event`): its words and each tool call with its result, never its thinking; its model and what its context holds from each of its replies, and what Claude Code says it is doing (`task_progress`, such as "Running Print current date") with its last tool (`subagent_progress`). Its report (`subagent_report`) or the call's own result ends it.
- Read from Claude Code 2.1.332 in print mode on 2026-12-05, in a probe run on haiku with two subagents: every Agent call was launched in the background, even one that did not ask, and each subagent's records came out while it worked.
- The run's own feed is unchanged: the call is one step, and a background subagent's report its own row (`033-claude-code-agents`).
- A row still out when its run ends reads unknown: a subagent lives only as long as its run's process.
- What its context holds shows as tokens. Its share of the window shows only when the model list knows the model, which a Claude model's own id usually is not.
- Live only, as teams rows are: a run read back from its saved session has none.

## Out of scope

- Starting, stopping, messaging, steering or waiting for a teams agent from the app or the host.
- Any change to what a run's agent may do with pi-extended-teams, or to how its harness waits for agents (`src/cli/harnesses.mjs`).
- Teams agents of the main chat.
- Messages to a Claude Code subagent (`SendMessage`), and a subagent's own subagents.
- An agent's own children (teams' nested read agents) as rows of their own. They report to the agent that started them.
- Completion group journals, checkpoints and claims.
- Counting teams agents' tokens or cost in hobkin's usage. The tokens a row shows are what its context holds, for the user to read; nothing adds them up.
- Measuring hobkin's own helpers' tokens or keeping their times for the rows.
- What loads in each kind of run, which `038-resources` decides.

## Acceptance

- ~~A1. While a durable hobkin's turn or a routine run has pi-extended-teams agents, its screen shows them, running ones first. A durable hobkin's page lists each with its name, the first line of what it was asked, its status, when it started to the second, and when it finished or failed. A routine run's screen shows each with its name, status and time, and the rest in its label and in the list one click away. A run that started none looks as it did before.~~ Retired on 2026-11-27: the pill and its list gave way to the rows under the input (A8).
- A2. With teams' files missing, unreadable, malformed or for another session, the rows come from the run's own spawn calls, reports and wakes. A reader error never fails the run and never keeps the screen from drawing.
- A3. teams' files fill a run's rows only when their session is the one the run's own spawn result named, as both `config.json` and `lead-session.json` say. An agent of the same name in another session, or an earlier run of the same name in the same session, never fills a row.
- A4. A spawn event can establish that an agent started. Once its membership is known, it must also have a fresh heartbeat or have just joined a live run (90 seconds). An inactive member, a matching lifecycle quarantine, or a confirmed stop is not live. A missing heartbeat or report does not prove that the work succeeded or failed.
- ~~A5. Opening a row shows, read only, what it was asked, its status and times, its last steps when teams kept its session, and the messages between it and the run, or says there is nothing to show. Escape puts the keyboard back on the row.~~ Retired on 2026-11-27: the sheet gave way to the navigator (A9).
- A6. Nothing in hobkin starts, stops, messages or waits for a teams agent. The rows and the navigator have no such control. Teams agents never appear in `jobChildren`, `mainChildren`, Stop or Force targets, helper counts or budgets, and hobkin writes nothing in teams' folders.
- A7. A run's pi-extended-teams tool calls behave exactly as before the layer existed. hobkin filters, wraps, blocks or limits none of them, and the events the run's harness handles are the same ones, unchanged.
- A8. Each page shows the current subagents under its input, running first, ten visible rows at most. Rows show the name, model and level, tier, time out, known context use and current work. Ended or unknown agents leave; with none left the strip disappears.
- A9. Down or a row click opens details above the same grid without moving its rows. The list remains selectable and up to date. The navigation and scrolling keys still work, and Escape returns focus to the opener when it remains present.
- A11. When one of an agent's teams agents finishes, alone or in a group, the agent's conversation shows one row for it where its result arrived, with the agent's name, reported or failed, and the report's summary; a click opens the whole report as Markdown. Any other message shown to the user stays the agent's words. The window reads a group member's report only from teams' report folder for that session.
- A10. A running teams agent says what it is doing in its own words from teams' runtime file, only while it runs and up to 200 characters, and what its context holds from its own session's last response that measured anything, as Pi counts it. A response cut short or failed counts nothing. Without those files a row has neither.
- A12. A Claude Code run's subagents show under its input as teams agents do: one row each, named by its call's description, with its type, its model, how long it has been out, what its context holds and what Claude Code says it is doing. The navigator shows what it was asked, its last steps and its report. It leaves the list once it reports or its call returns, and reads unknown when its run ended first. The run's own feed is unchanged. (2026-12-05)

## Proof

Partial A3 formal checkpoint: [`TeamsReportIdentity.tla`](../tla/teams/TeamsReportIdentity.tla) and [`TeamsReportIdentity.cfg`](../tla/teams/TeamsReportIdentity.cfg). `Accept` and `Ignore` abstract the stored-report identity gate; `InitSafe` and `PreserveIdentity` cover the selected report category. Assumes one row and one candidate, with the session IDs and spawn-window comparison already evaluated; earliest-record selection, name reuse, membership and lifecycle matching are not modeled. The existing session identity fixture exercises the reader, not an executable model comparison. A2, A4, A6–A11 remain outside this proof; joint invariants with 010, 021, 034 and 038 and native geometry, focus, live heartbeat and read-cost evidence remain open.

- ~~A1.~~ Retired with its acceptance.
- A2. `hobkin/test/cli-teams-agents.test.mjs` › "without teams' files, or with broken ones, the rows stand on the run's own events"
- A3. `hobkin/test/cli-teams-agents.test.mjs` › "teams' files count only for the session the run named, and a name alone never matches"
- A4. `hobkin/test/cli-teams-agents.test.mjs` › "an agent never seen to end reads unknown once its run ended or teams no longer lists it"
- ~~A5.~~ Retired with its acceptance.
- A6. `hobkin/test/cli-teams-agents.test.mjs` › "reading teams' files writes nothing there"; `hobkin/test/cli-application.test.mjs` › "a run's teams agents travel in teamsAgents, never in jobChildren"; check: `rg teamsAgents` in hobkin and the client finds only the reader, the snapshot, the protocol type, `ui/src/features/teams/` and their tests, and nothing in stop, Force, children or usage code.
- A7. `hobkin/test/cli-teams-agents.test.mjs` › "observing a run's events changes none of them"; check: `git diff` shows `src/cli/harnesses.mjs`, `src/cli/bridge.mjs` and the pi-extended-teams package untouched by this work, and `observeActivity` hands the reader each event after the run's own feed has it.
- A8. `ui/test/agent-activity-rows.test.ts` and `ui/test/teams-rules.test.ts` cover the live roster and row contents.
- A9. `ui/test/teams-agents-read.test.ts` and `ui/test/agent-activity-rows.test.ts` cover live updates and navigation. Window check: compare the bounding rectangles of the same rows and chips before, during and after opening details at wide and narrow widths.
- A11. `hobkin/test/cli-job-activity.test.mjs` › "a report one of the run's agents sent back is a step of its own: who sent it, its summary, and the report to open" and "agents that came back as one group each get a report step from the group's index, once, with where their report is kept"; `host/test/teams-report.test.ts` › "a teams agent's report is read from its group's folder, and only from there"; `ui/test/agent-report-step.test.ts` › "an agent that came back in a group has no report of its own in the step, only where teams keeps it"; `ui/test/agent-report-step.test.ts` › "a report one of the agent's agents sent back is a step of its own: who sent it, its summary and the report to open" and "the agent's line says whose report came in last, not that a tool was used"; check: still render of the rows, dark.
- A10. `hobkin/test/cli-teams-agents.test.mjs` › "a running agent says its latest progress and how many tokens its context holds, from teams' own files" and "an agent's steps and messages come from its own session and the inboxes, cut to size".
- A12. `host/test/claude-code-stream.test.ts` › "a subagent's own work reaches the rows under the input as a teams agent's does, and the run's own feed keeps one row for its call"; `hobkin/test/cli-claude-agents.test.mjs`, its four tests; `hobkin/test/cli-application.test.mjs` › "a Claude Code run's subagents travel in teamsAgents beside a Pi run's teams agents, never in jobChildren". The records in the stream test have the shapes the real Claude Code 2.1.332 printed in the probe run of 2026-12-05. Not seen yet: the rows in the live window, which needs the host restarted onto this code (S16).

## Steps

S1 comes first, then S2 and S3 can be built at once (S3 against the protocol type until S2 lands). S2 wires the reader in last, after its tests pass, so the live host never runs it untested. S5 needs the user's go-ahead.

Note, 2026-11-15. S1 to S4 are built and their proofs pass: the reader's 8 tests (red first against an empty module), the publication test in `cli-application.test.mjs` (red against the application at HEAD, green with the wiring), the window's 2 rule tests, the client typecheck, and still renders of both screens, the opened sheet and its list, light and dark (server markup with the app's built CSS, no browser). Three other tests in `cli-application.test.mjs` fail the same way at HEAD without this work (tool lists and harness options), and are not this spec's. Not seen yet: a real Pi run with pi-extended-teams writing these files while hobkin reads them, the sheet's focus and Escape in the live window, and the reads' cost on a busy session. S5 covers the first two.

- [x] S1 (A2, A3, A4, A5, A6, A7). Runtime: the reader, unwired. Files: new `hobkin/src/cli/teams-agents.mjs`; tests new `hobkin/test/cli-teams-agents.test.mjs`, with fixture folders and fake events, no real Pi and no real `~/.pi`.
- [x] S2 (A1, A6, A7). Runtime: `hobkin/src/cli/application.mjs` hands each run's events to the reader after its feed, publishes `teamsAgents` beside `jobChildren`, and closes the reader with the app.
- [x] S3 (A1, A5, A6). Window: new `shared/protocol/teams.ts` and one field in `shared/protocol/snapshot.ts`; new `ui/src/features/teams/` (`rules.ts`, `use-teams-agents.ts`, `TeamsStrip.tsx`, `TeamsAgentSheet.tsx`); the strip in `ui/src/features/work/AgentScreen.tsx` and `ui/src/features/hobkins/HobkinScreen.tsx`; tests new `ui/test/teams-rules.test.ts`.
- [x] S4 (A1, A5). Still renders without a browser: a routine run's screen, a durable hobkin's page, the opened sheet and its list, with four teams agents, light and dark.
- [ ] S5 (A4, A9). With the user's go-ahead, once the live host has taken the new runtime: a durable hobkin asked to start one teams agent shows it running, then done, with its steps.
- [x] S6 (A10). Runtime: the reader keeps teams' `latestProgress` and counts the context tokens of the agent's session as it reads its steps (`hobkin/src/cli/teams-agents.mjs`); `progress` and `tokens` in `shared/protocol/teams.ts`. Red first: the new reader test failed on `tokens` before the change.
- [x] S7 (A8, A9). Window: `ui/src/features/teams/activity.ts` (the rows' words, order and keys), `use-activity.ts` (the agents and the navigator's state) and `SubagentActivity.tsx` (the rows and the navigator), under the inputs of `HobkinScreen.tsx` and `RunPage.tsx` and at the foot of `MainAgentScreen.tsx`. The teams line (`TeamsStrip.tsx`), the helpers line, the sheet and their drops are gone from `AgentLines.tsx`. Still renders of the rows and the navigator, light and dark.
- [x] S9 (A8, A9). The rows as the GitHub page draws its cards: faces, chips with icons at one width each on a grid whose name column fits the longest name, its own words apart from what it was asked, and no empty line under them; the navigator lists the same rows. Still renders, light and dark, wide and narrow.
- [x] S14 (A11). A group's index gives each finished member a report step (`job-activity.mjs`, red first); `teams.report` in the registry and `host/src/teams-report.ts` read its file (red first); the row reads it as it opens (`kept-report.ts`, `steps.ts` red first, `StepView.tsx`).
- [x] S13 (A11). Runtime: a `pi-extended-teams-report` message is an `agent_report` step (`job-activity.mjs`, red first); `AGENT_REPORT` in `shared/protocol/activity.ts`; window: a `report` step (`steps.ts`, red first) drawn as a fold row that opens to the report (`StepView.tsx`).
- [x] S12 (A8). A running row's words read at 80% of the text color and end in three dots that light in turn (`aa-dots` in `agent-activity.css`); its own trailing dots are dropped (red first).
- [x] S11 (A8). Each chip kind in its own column, each chip as wide as its words at its column's right; empty columns take no room. Still renders: rows with no context yet, rows with everything, and a narrow page.
- [x] S10 (A9). The navigator renders into the right side (`data-canvas-surface` in `Canvas.tsx`) at a 2.5% inset, above its menu; with no right side, over the window. Still render over a mock right side, light and dark.
- [ ] S8 (A8, A9, A10). Live: once the host has restarted onto S6, a durable hobkin's teams agent shows its tokens and its own words under the input, and Down opens the navigator on it.
- [x] S15 (A12). The stream gives each subagent's start, steps and progress (`host/src/claude-code/stream.ts`); `ClaudeAgents` makes them rows (`hobkin/src/cli/claude-agents.mjs`) that the application publishes in `teamsAgents` beside the teams agents; `from: 'claude'` in `shared/protocol/teams.ts`, and the navigator's two source lines say Claude Code for it. Red first: the stream test and the publication test failed with no rows, the reader's tests on a missing module.
- [ ] S16 (A12). Live: once the host has restarted onto S15, a Claude Code hobkin asked to start a subagent shows it under its input while it works, and Down opens the navigator on its steps.

## Open questions

- teams writes under `os.homedir()` of the Pi process. A launcher whose environment sets another `HOME` sends teams' files there, and hobkin, reading its own home, then shows rows from the run's events only. (a) Keep it so. (b) Read under the launcher's `HOME` when it sets one: one more place hobkin reads, chosen by a setting the user made for another reason.
