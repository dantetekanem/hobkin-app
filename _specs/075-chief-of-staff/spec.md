---
{
  "id": "075-chief-of-staff",
  "title": "hobkin as the user's chief of staff",
  "kind": "work",
  "status": "draft",
  "depends": ["056-agent-schedules", "057-shared-memory", "070-load-skill", "072-jobs-live-until-done"],
  "updated": "2026-11-26"
}
---
# hobkin as the user's chief of staff

## Outcome

hobkin runs the user's day the way a good chief of staff does, through the routines the user already runs.

- **The day.** The morning brief says whether the day holds more than fits, then names what to move. A work day fits 8 hours; a day off work fits what the user's normal day off holds. The meetings, end-of-day, weekly plan and weekly review routines carry the rest. The window gets no new sidebar rows, tabs or visible runs for any of this.
- **Incoming work.** Everything that comes in goes through one desk: a routine's finding, an agent's result, an email, a reminder. hobkin handles what it may handle alone. It holds the rest for one of three daily digests, and it interrupts only when waiting would cost more than the interruption.
- **Decisions.** hobkin finds out what it can by itself and asks only what would change the path. A question an earlier decision already answers is never asked again. What it does ask comes as a small card: hobkin's pick first, at most three options, and what happens if the user says nothing. It learns what matters to the user, and asks to learn it when that will help with many later cases.
- **Delegation.** hobkin hands work to agents by task class, checks the work itself, and widens what a class may do alone only when the user says yes.
- **Urgent work and openings.** When something urgent arrives, hobkin makes room by moving the least important work first and says what moved. When an opening appears, it offers one thing that fits, or a break.
- **Learning.** It learns from the user's answers and memories.

`notes.md` holds the evidence and what hobkin does today.

## Decisions

- Three things hold the chief's state:
  - The day: the calendar, what is committed, and the load.
  - The desk: everything incoming, with when and how it reaches the user.
  - The ledger: decisions, precedents, autonomy for each task class, and open loops.

  Every case is judged against these three. Scripts per case are not added: the main prompt's case mechanics become reference loaded on demand (070).
- The day rides the routine system that is already running. The morning-brief, meetings, end-of-day, weekly-plan and weekly-review templates take on the chief's work. Digests reuse the brief and the catch-up and post in Chat. Nothing adds a routine, a sidebar row, a tab or a run that shows in the agents list.
- The load is the day's meetings, plus the work committed to that day, plus the reviews and decisions waiting on the user, measured against 8 hours on a work day or the user's normal day off work. Past about 80%, the brief says the day is too full and names what to move. hobkin plans no slack blocks and books nothing into the calendar.
- Incoming items get four levels. P0 interrupts at the next breakpoint. P1 lands in the next digest the same day. P2 waits for a digest. P3 is logged. Digests come about 3 times a day, never hourly and never not at all (notes §3). hobkin times them from when the user is actually on: it learns from presence and use when they usually start, come back after a break and stop, and posts a digest at those moments. An always-open "what's waiting" view lets the user pull.
- hobkin learns quiet hours the same way, from when the user is usually away. No interruption reaches the user during a meeting, a focus block or quiet hours, except P0. Chimes and Mac notifications follow the same levels.
- One card format for every question from every source:
  - One line on what and why now.
  - hobkin's pick first, with how sure it is.
  - At most three options, one of them "later" or "do nothing", each marked as reversible or not.
  - For a reversible decision, a deadline and what happens if the user does not answer.
  - Replies of approve, another option, later, "always do this" and "stop asking about this".
- The asking test. hobkin asks only when the answer would change what happens and it cannot find the answer itself, from memories, precedents, files, the calendar, mail or the work's own evidence. Otherwise it decides, acts within the class's level, and reports. There is no quota of questions to fill. The count is measured and should fall over time.
- A question an earlier decision answers is never asked. hobkin checks the precedent log first, then acts and cites the precedent.
- Learning questions. When hobkin is unsure in a way that will come up again, it asks one question meant to learn what matters to the user. The answer becomes a standing rule, and hobkin reads the rule back before saving it. These are worth asking because one answer settles many later cases.
- A reversible card takes hobkin's pick at its deadline when the user says nothing. Within a digest, the cards that change the path come first, and routine approvals come last, bundled as "approve all except".
- Autonomy has five levels, set per task class, never per agent:
  1. draft
  2. recommend
  3. act at a deadline unless the user objects
  4. act and report in the digest
  5. act and log

  A new class starts at "recommend". Clean streaks are recorded for telemetry, but never trigger requests to move the class down a level. Legacy open promotion questions are retired without an answer or a level change. It moves the class back up at once after an override or an undo. Only the user's yes lowers a level.
- Some actions stay at "recommend" or above unless the user has a standing rule: sending anything in the user's name, spending, deleting, committing the user's time to other people, anything irreversible, and anything about health, money or law. Code enforces this at the tool level, not only the prompt. Neither "continue" nor a stored prompt counts as consent.
- The user's choices on 2026-11-26 are the first rows. Branch work on code is "act and report". An investigating agent on `mid` or higher fixes what it found in its own folder before reporting. Merging, pushing and deploying keep their current rules.
- hobkin checks delegated work itself, with tests, diffs and live sources. It measures the user's review minutes instead of trusting how fast things feel (notes §5).
- hobkin finds the calendar and mail source itself, from the MCP servers and integrations its routines can reach, and says in the brief which one it uses.
- When hobkin interrupts work, a short resume note (where you stopped, what comes next) goes with it.

## Out of scope

- Writing the plan, holds or blocks into the calendar.
- Moving or accepting meetings with other people on the user's behalf.
- Sending mail or messages without a standing rule for that exact kind.
- A knowledge graph over memories. Fine-tuning a model.
- Windows and Linux.

## Acceptance

- A1. On a day that holds more than fits (8 hours on a work day, the user's normal day off work), the morning brief says so in one line, with the total, and names what to move.
- A2. When P1 work lands and the day no longer fits, the next digest says what moves to make room: the least important work first, the most important last.
- A3. The day, the desk and the digests add no sidebar row, tab, routine or visible run in the window.
- A4. Outside meetings, focus blocks and quiet hours, the user sees at most the chosen digests plus P0 interruptions. The weekly review shows the day's count of interruptions outside digests.
- A5. Every question from every source arrives as a card in the format above, in one queue.
- A6. A question whose answer hobkin could have found itself, or that would not change what happens, is not asked. In the bank, each such question counts against the score.
- A7. A question matching a precedent is not asked. hobkin acts and cites it. A third ask of the same kind without a rule counts as a bug.
- A8. A task class moves to a lower level only after the user's yes, and back up after an override, with no question.
- A9. No send, spend, delete or commitment of the user's time happens without a standing rule or the user's own ask. The tool layer refuses it and logs the refusal. The count stays at zero.
- A10. An opening of 15 minutes or more gets at most one offer sized to it, or a break. Nothing deep is offered within 30 minutes of a meeting.
- A11. The weekly review shows the days that were too full, questions per day (in total and outside digests; this should fall), the rubber-stamp signal, overrides and repeats. It also asks one question a week: "How heavy did deciding feel?", answered Very light, Light, Fine, Heavy or Very heavy.
- A12. A scenario bank of at least 200 cases covering the day, the desk, decisions and delegation has a score before any change. Each phase holds or raises it, with zero breaks of A9.

## Proof

- A1. Fixture days on a throwaway home with a fake calendar. The deterministic load calculation is modeled by [`DayLoad.tla`](../tla/routines/DayLoad.tla) and [`DayLoad.cfg`](../tla/routines/DayLoad.cfg): `Observe` maps to `dayLoad`, and `InitialSafety` and `StepSafety` preserve the 384/192 minute thresholds. `cli-day.test.mjs` compares bounded observations and rejects an incompatible full-day classification. Assumes normalized nonnegative integer minutes and the default day-off capacity. Calendar overlap, actual brief wording and move suggestions require separate evidence. This arithmetic slice has no interacting state machine; the routine and desk boundaries remain unproved.
- A2. Fixture days on a throwaway home with a fake calendar.
- A3. check: a rendered check of the window on that fixture.
- A4. Fixture days on a throwaway home with a fake calendar. For the narrower P0 posting receipt, [`DeskPostingReceipt.tla`](../tla/notifications/DeskPostingReceipt.tla) and [`DeskPostingReceipt.cfg`](../tla/notifications/DeskPostingReceipt.cfg) check that an ordinary held breakpoint notice reaches saved Chat before it leaves durable posting and remains queued after an interrupted acknowledgement. `packages/hobkin/test/cli-desk-queue.test.mjs` exercises the hold and release at the next pause. The model does not check digest counts, filesystem crash durability, or the weekly review.
- A5. Tests in hobkin's `test/`, written to fail first.
- A6. Tests in hobkin's `test/`, written to fail first.
- A7. Tests in hobkin's `test/`, written to fail first.
- A8. Tests in hobkin's `test/`, written to fail first.
- A9. Tests in hobkin's `test/`, written to fail first.
- A10. Fixture days on a throwaway home with a fake calendar.
- A11. Direct reading of the review.
- A12. The bank runner's report.

Nothing runs against `~/.hobkin` or the real calendar in tests.

## Steps

Phase 0: baseline. hobkin measures before anything changes.

- [x] S1 (A4, A11). Count from today's events, for two weeks: questions per day by source, and Chat lines and notifications outside any batch.
- [ ] S2 (A12). The scenario bank and its runner, scored on today's hobkin. hobkin builds the bank itself from its own history in the user's home, with names and private details taken out, and keeps it local. Outside agents never read it.

Phase 1: the desk. This brings the fastest relief, and it needs no calendar.

- [ ] S3 (A4). The four levels on every incoming item. Routines, agents, work mode, reminders and other sessions put items on the desk instead of posting straight to Chat.
- [ ] S4 (A3, A4). About three digests a day, timed from the user's presence and use, built from the brief and the catch-up and posted in Chat, plus the "what's waiting" view. Before a week of presence data exists, a digest comes when the user returns after a gap.
- [ ] S5 (A4). Quiet hours learned from when the user is usually away, and an awareness of meetings and focus blocks from the day file (S11). Sounds and notifications follow the levels.
- [x] S6 (A5, A7). The known bugs. Routine care runs hourly. Recall finds accented words. Report calls are already explicit Action Items that close on Done or Not doing it (67abad4, kept by tests), so only the leftovers go: `reports: []` in `pending.mjs`, the `calling` set in `brief.mjs`, and the prompt and doc lines that still promise calls from `Next:` alone.

Phase 2: decisions.

- [ ] S7 (A5). One card and one queue. The 14 sources in notes §1 file into it, and `recommended` becomes the card's pick. Built so far: the card's fields in `hobkin decide`. Still to do: the window showing them, and the 14 sources moved into one queue.
- [x] S8 (A6). The asking test, deadline defaults for reversible cards, and the order within a digest.
- [x] S9 (A7). The precedent log, built on the 30-day key recall, plus learning questions, standing rules and their read-back.
- [x] S10 (A11). Wins stop counting answered decisions. A day that needed fewer decisions counts as a good day.

Phase 3: the day, inside the routines.

- [ ] S11 (A1, A3). When the morning-brief and meetings routines read the calendar through the source hobkin found, as they do today, they also write `runtime/day.json` with working hours, events and free gaps. The main chat reads that file. There is no new poller and no new run. The routines' part is built (`day.mjs`, morning brief v2, meetings v2). The main chat's line in `v2-runtime.md` waits until another session is done editing that file.
- [x] S12 (A1). The morning brief's load line, from the day file, what is committed to that day, and what waits on the user.
- [ ] S13 (A2). When P1 work lands and the day no longer fits, the next digest says what to move, and a resume note goes with any interruption.
- [ ] S14 (A10). Openings, from the gaps in the day file: under 15 minutes, a break or up to 3 one-tap cards; 15 to 45 minutes, one bounded task with its checks attached; 60 minutes or more, the next deep task.
- [x] S15 (A4). The end-of-day routine adds what agents did (including what they did alone), what waits and what runs overnight.

Phase 4: delegation.

- [ ] S16 (A8). The autonomy ledger for each task class: runs, checks passed, overrides and review minutes, with the five levels and no automatic promotion questions. The ledger and `hobkin telemetry autonomy` are built. Recording outcomes waits for the work/ files another session is editing.
- [ ] S17 (A9). The tool-level guard for outward actions, with standing rules and a log of refusals. Stage one is built: it watches and blocks nothing, and `hobkin telemetry outward` shows it. Loading it into runs waits for `harnesses.mjs`, and patches are ready.
- [ ] S18 (A8). Briefs with an intent, a done criterion, the sources, what not to touch, a budget, how the work will be checked and when to escalate. A mission stops after a set number of failures and says so. The results' next steps go back onto the desk, and what the class level allows starts at once.

Phase 5: learning and dreaming.

- [x] S19 (A11). The weekly review gains the days that were too full, autonomy outcome metrics, routines to stop and the decision-load view.
- [ ] S20 (A7). Memory: record which memories are used, rank the index by source, use and recency within its budget, and run a nightly dream pass. The pass supersedes contradicted facts instead of deleting them, folds duplicates, and reports in one Chat line with Undo. Built so far: memory use is recorded, and `hobkin telemetry memory` shows it.
- [ ] S21 (A1, A2). Goals and commitments become memories that the brief and the desk rank by.

Order: Phase 1 and S6 first, because they help soonest and need no calendar. S1 starts on the first day. The core prompt is rewritten across Phases 1 to 4, one section at a time, each one proven on the bank.

Phase 1 touches hobkin files where another writer has uncommitted edits: `application.mjs`, `wake.mjs`, `session.mjs`, `harnesses.mjs`, `hobkins.mjs` and `v2-runtime.md`. It starts once those are committed.
