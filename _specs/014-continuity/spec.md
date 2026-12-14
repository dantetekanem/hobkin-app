---
{
  "id": "014-continuity",
  "title": "Continuity",
  "kind": "work",
  "status": "draft",
  "depends": ["002-host", "003-chat"],
  "updated": "2026-11-09"
}
---
# Continuity

## Outcome

Nothing is lost between sittings or between front ends. The app reopens where the user left it. Work that was running survives closing the window, and a crash never repeats work. Each run still inherits its own memory. The terminal app and the client show the same hobkin.

## Decisions

### Reopen where the user left off

- The host keeps `client/state.json` in the home: the screen, the sidebar section, the divider position, the open review with its step and camera, the code panel's height and whether it is open, the open page, and the unsent text in the input.
- The host sends this state in `hello`, and the UI restores it before its first paint.
- The UI saves changes through one command, at most twice a second.

### Work survives a quit

- hobkin's receipts stay the rule: a run is admitted before it starts and finished before it is reported, and a run without a receipt becomes interrupted and is never replayed.
- Closing the window while agents or routines are running asks one question with two answers: keep working in the background, or stop the work and quit. The terminal app asks the same question for agents in panes.
- "Keep working" closes the window and leaves the host running. Opening the app again attaches to that host through `client/host.json`.
- "Stop the work" interrupts the runs, waits for their receipts and exits the host.
- With nothing running, closing the window exits the host.
- While work runs, the host keeps the Mac awake, as the terminal app does. The display may still sleep.
- A message the user sent that the model never read comes back to the input (the user, 2026-11-23: "the main agent is terrible, terrible tracking context. is he losing new messages?"). A message sent while the main agent works is steered into its turn, and the model reads it after the tool calls under way. Stop already hands the unread ones back. A close, a restart onto newer code and a crash did not: the words were gone, and the news they carried, such as a session that ended, was already marked heard. Now hobkin keeps what was not read. At a close it asks the session for its unread queue. After a crash, a steered message whose words are not in the session file was not read. When hobkin opens again those words are in the window's input, ahead of what the user had typed, once. hobkin does not send them to the model again by itself, so "never replayed" holds. News counts as heard only once the model read the message that carried it.

### Memory from run to run

- hobkin's rules are unchanged: a run gets its routine's working memory, recent log lines and latest outcome (`src/prompts/background.md`, "Continuity"). The client shows these in a routine's detail (`010-routines`).

### The same data as the terminal app

- One home, one owner at a time. The lock decides, and the client waits its turn (`002-host`).
- The client writes only inside `client/`, `canvas/` and `work/<slug>/reviews/`, plus whatever hobkin's own code writes.
- The first-run setup's answers are kept in `client/setup.json` (`025-onboarding`), written whole under another name and moved into place, private to the user. hobkin's own copy of them (`setup.json`) and what the setup hands work mode are written by hobkin's own code.
- Earlier main sessions, one for each `/reset`, are listed read-only in the sidebar's History section.

## Out of scope

- Syncing between machines.
- Running the terminal app and the client on one home at the same time.

## Acceptance

- A1. After quitting and reopening, the app shows the same screen, sidebar section, divider position, open review at the same step with its code panel as it was, and the same unsent text in the input.
- A2. Closing the window with a run active asks whether to keep working or stop. With nothing active it asks nothing.
- A3. After "keep working", the run finishes with the window closed, and reopening the app shows its result and report.
- A4. After "stop the work", the run is recorded as interrupted, and the next start does not run it again.
- A5. After the host is killed during a run, the next start shows that run as interrupted with the time, and does not run it again.
- A6. After a session in the client, the terminal app opens the same home without an error and shows the same messages, routines and reports. The reverse also holds.
- A7. A reload of the window, or a crash of the UI alone, reattaches to the running host and loses no message.
- A8. The History section lists earlier main sessions with their dates. Opening one shows its messages read-only.
- A9. While a run is active the Mac does not idle-sleep, and it can sleep again once nothing is running.
- A10. News a message carries (a session that ended, a card's action, a handed-over message, the brief) counts as heard only once the model has read that message. A message steered into a running turn and never read, because the turn was stopped or hobkin closed or crashed, leaves its news unheard, and the next message carries it.
- A11. A message hobkin accepted that the model never read is not lost when hobkin closes, restarts or crashes. When hobkin opens again it is in the window's input, ahead of what was typed there, once. hobkin never sends it to the model again by itself.

## Proof

The persisted-text portion of A11 is modeled in [`UnreadRetention.tla`](../tla/continuity/UnreadRetention.tla) with [`UnreadRetention.cfg`](../tla/continuity/UnreadRetention.cfg). `Keep`, `Open` and `Forget` correspond to `keepUnread`, `readUnread` and `forgetUnread`; `Retention` proves preservation across save and reopen and `InitialType`/`StepType` establish closure of the modeled text collection. Assumptions: readable storage, at most two distinct nonempty texts in this instance, no concurrent writer, and no failure during atomic replacement. `OldestPreserved` additionally proves that saving and reopening retain the first text within the two-text bound. This abstraction does not establish order beyond two distinct texts, message identity, UI insertion, crash detection or automatic-send behavior. The implementation deduplicates by text and truncates to 20 entries; unbounded message retention is not established. The focused conformance check `packages/hobkin/test/unread-retention.test.mjs` compares all 343 three-action traces over two distinct texts with the ordered persisted text collection, and rejects incompatible Open transitions that lose or reverse retained text.

A8's dated read-only history slice is modeled in [`HistoryRead.tla`](../tla/continuity/HistoryRead.tla) and [`HistoryRead.cfg`](../tla/continuity/HistoryRead.cfg). `List` and `Open` map to `History.list` and `History.open`; `Initial`, `Step` and `ReadOnly` establish the dated ordering and stable collection. Assumptions: two readable completed conversations with distinct dates, no external mutations, no file limit reached. The model abstracts message contents and native sidebar rendering. `host/test/history-read-traces.test.ts` checks 27 three-action traces against real files and rejects reversed date order.

A1's reload parser slice is modeled in [`LocationRestore.tla`](../tla/continuity/LocationRestore.tla) and [`LocationRestore.cfg`](../tla/continuity/LocationRestore.cfg). `Observe` supplies saved input and `Read` maps to `readSpot`; `Initial`, `Step`, `ValidRestore` and `RejectInvalid` prove recognized screens restore and unsupported screens do not. Assumptions: two recognized screens, malformed or absent screens represented by abstract values, no storage failure. `ui/test/location.test.ts` checks 16 pairs and rejects an incompatible constant restoration. A1's full quit/reopen contract is not established: `ui/src/app/location.ts` explicitly uses session storage for reloads, and `host/src/host.ts` sends `viewState: null`; this differs from the specified host-persisted view state.

For native window placement, [`NativeWindowSave.tla`](../tla/host/NativeWindowSave.tla) and [`NativeWindowSave.cfg`](../tla/host/NativeWindowSave.cfg) check the debounce worker for up to three move or resize events. `Safe` proves that only one worker holds the debounce latch and that it cannot sample a future generation. The latch is released before the plugin call, so the model allows a new worker while an earlier save is pending. This does not establish timing, successful writes, or restoration after reopening.

Shared boundaries still require proof: host ownership and recovery (002-host), and chat delivery and recognition (003-chat). The remainder of A1, A2–A7, A9–A10 and the remainder of A11 are not covered by these models; A8 native presentation remains unverified. Visual restoration, window prompts, cross-front-end behavior and power assertions require separate empirical evidence.

- A1. `host/test/view-state.test.ts` › "saves and returns the view state"
- A2. check: close the window with a scripted run active, then with none.
- A3. `host/test/lifecycle.test.ts` › "a detached host finishes its run and a new window attaches"
- A4. `host/test/lifecycle.test.ts` › "stop interrupts with a receipt and nothing replays"
- A5. `host/test/recovery.test.ts` › "marks an unfinished run interrupted and does not replay it"
- A6. `host/test/shared-home.test.ts` › "hobkin's own application opens a home the client used"
- A7. `ui/test/connection.test.ts` › "reconnects and replaces stale state"
- A8. `host/test/history.test.ts` › "lists earlier main sessions read-only"
- A9. check: `pmset -g assertions` shows the assertion during a run and not after.
- A10. `hobkin/test/cli-unread.test.mjs` › "a steered message counts as read once Pi puts it into the turn, and one a stop takes back never does", › "the news a steered message carries stays unheard until the model reads it, and a stop leaves it for the next message" and › "the news a steered message carries is heard once the model reads it, and the next message does not carry it again"
- A11. `hobkin/test/cli-unread.test.mjs` › "a close keeps what the model never read, and the next open keeps it once and sends nothing", › "a close whose queue never answers goes on without it", › "after a crash, steering whose words the session file does not hold is kept, and nothing is sent again" and › "after a close, what the model never read waits in the snapshot for the window, without hobkin's notes, until the user sends again"; `ui/test/chat-unread.test.ts` › "what hobkin kept of the words it never read goes into the input once it is open, and a new connection does not add it again"; `ui/test/conversation-draft.test.ts` › "what hobkin kept of the words it never read goes ahead of the draft once, and a reload does not add it again"

## Steps

- [ ] S1 (A1). View state: the file, the command, restore before first paint.
- [ ] S2 (A2, A3, A4). Window close choices, the detached host and re-attach, in the Tauri shell and the host.
- [ ] S3 (A5, A7). Recovery checks for a killed host and a reloaded window.
- [ ] S4 (A6). The shared-home test against hobkin's application, both directions.
- [ ] S5 (A8). History of earlier sessions.
- [ ] S6 (A9). Stay awake while work runs.
- [x] S7 (A10). Runtime: news is marked heard when the model read the message that carried it. hobkin 491bb3b. Run with fake sessions only: the path through Pi's own process was checked by reading.
- [x] S8 (A11). Runtime and window: a message the model never read is kept across a close, a restart and a crash, in `runtime/unread.json`, and handed back to the input through the snapshot's `unread`. hobkin 491bb3b, window 807b9ca. The words go when the user's next message is taken. Not seen live. Known gap: a message Pi rewrites before the model reads it, such as a skill it expands, is not matched, so its news repeats once.
