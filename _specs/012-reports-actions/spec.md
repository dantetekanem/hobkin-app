---
{
  "id": "012-reports-actions",
  "title": "Reports and action items",
  "kind": "work",
  "status": "draft",
  "depends": ["002-host"],
  "updated": "2026-12-16"
}
---
# Reports and action items

## Outcome

Two screens for what hobkin brought back. Reports holds what finished runs found. Action items holds everything waiting on the user: questions, finished branches, steps only a person can take, and reports with a call to make.

## Decisions

- Both screens render hobkin's snapshot (`reports`, `decisions`, `waiting`) and call hobkin's actions.
- The top of the Reports list narrows it. All and Unread come first, with how many are unread, and the list starts on All. One menu chooses a type: Everything, Routines, Work or Catch-ups. Under Routines a second menu chooses a category. The search looks in each report's title and in what it found. The counts stay inside the menus, so the closed list says only what is chosen.
- Under Unread a report keeps its row after it is read, so the list never moves under the reader. The next visit to Reports, or choosing Unread again, lists only what is unread.
- A row shows the report's name, its time and two lines of what it found. A gold ball marks it unread. A critical report has a red ball and a blocked one an orange ball, which reading empties to a ring. No word on screen repeats that; a screen reader is told. Reports opens on the newest unread report (or newest if all are read) in a full-width plain-text reader beside the list with no separate overview screen or close button. One top line carries the source mark, name, time, duration, cost and "How it ran" alongside Next unread (`n`), Discuss (`r`) and Delete (which asks inline first with Keep it under the pointer). The finding is the headline directly, tinted subtly for critical/blocked reports with no boxes or "Useful"/"Critical" labels; "Next:" opens the body as plain text; short versions lead only on genuinely long non-critical reports behind gold "See more"/"See less" disclosures; "How it ran" replaces the raw JSON overlay with an opaque full-width step log; and "Catch me up" lives on Home beside the status chips.
- A report may fold a part away with `<details>` and `<summary>` (the user, 2026-11-23: "report rendering should support markdown and these html tags"). The reader draws the block as an unboxed fold, starting open when it says `open` or holds only a small plain-text note (and closed for longer notes, code blocks, tables, nested folds, or error details), with generic "Verification"/"Details" labels reading "See more"/"See less" and the Markdown inside it set as the rest of the report is. A fold may hold another. Every other HTML tag still shows as the text it is, and so does a fold written inside code, one with anything but `open` in its tag, and one that is never closed. The raw error hobkin puts at the end of a failed run's report is such a fold. The list's one line for a report never shows the two tags.
- A report's first line carries its triage (nothing new, useful, critical, blocked). The list shows it as a tone, as the conversation does for notices.
- "Reply in chat" attaches the report to the next message, as `r` does in the terminal app.
- An action item opens the way a question does: each thing it can do is written out in words, with arrow keys to choose and Enter to pick. Number keys answer directly.
- An action item for a finished branch offers its choices and "Review", which opens Change Review.
- The top bar counts decisions on Action Items and unread reports on Reports. The Reports count covers the whole inbox, regardless of its filters and pages. It leaves out deleted reports, including one waiting for Undo. Neither tab shows a zero.
- The Conversation sidebar can show one sentence from a completed, unread report marked Critical or Blocked in the last 24 hours. It uses the original finding, not an inferred failure or a rewrite. Critical comes first, then newest. It skips historical catch-ups, automatic worker tallies, repeated headlines and matches already in Chat, a digest or Action Items. It posts nothing and takes no focus.
- Dismissing the sentence puts away the current batch for this home, not the reports. Only new findings can take its place. Opening it goes to that exact published report.
- Discuss (2026-11-13). Every action item and every report has one control, Discuss, in place of "Reply in chat". It takes the road a report reply already takes (`reports/reply.ts`, then `conversation.send` with `item` or `report`): the item goes on the next message as context, beside whatever is written and never over it, and the keyboard goes to the message input. It sends, answers, approves and completes nothing, the item stays open, and its words to hobkin say so. `conversation.draft` is not used, because it replaces the draft. The context names the item exactly (`actions/discuss.ts`): its kind, its id as hobkin holds it, its title, where it came from, and all its card says. A report goes by its id, and the host sends hobkin's own record of it. Keys: `r` or `m` on an item, as on a report; Right reaches it on a card, Up and Down in the open card.

### What the two screens show, and what Discuss sends for each

Action Items lists only rows that decide something here (`isActionItem`). The rows it does not list are here too, since Discuss covers them should they be listed.

| Row | From | Listed | Offers besides Discuss | Identity Discuss sends |
| --- | --- | --- | --- | --- |
| A routine's question | decision, `answerTo.kind` `routine` | yes | choices, own words, hobkin's pick and why | `Decision: <id> (routine)`, `Routine: <id>` |
| A to-do a routine found | decision, `action` | yes | the same | `Decision: <id> (action)`, `Routine: <id>` |
| hobkin asking about a routine or a template | decision, `routines` | yes | the same | `Routine:` or `Template: <id>`, `File:` |
| A work item's question | decision, `work` | yes | the same | `Project: <slug>`, `Work item: <item>` |
| A step only the user can take | decision, `yours` | yes | the same | `Project:`, `Work item:` |
| A finished branch | decision, `merge` | yes | the same, and Review | `Project:`, `Work item:`, `Branch head:`, `Review: change:<slug>:<item>` |
| What work mode starts | decision, `pickup` | yes | the same | `Queue: <keys>` |
| Any other decision (`chat`, `reminder`, `outside`, `pair`, `subscription`, none) | decision | yes | the same | `Decision: <id> (<kind>)`, `Filed for: <hobkin's record>` |
| A learning proposal | `waiting.proposals`, a six-hex id | yes | its three choices | `Learning proposal: <id>` |
| A project proposal | `waiting.asks`, kind `proposal` | yes | Take it, Skip | `Project proposal: <slug>` |
| A sample, with no host | `actions/sample.ts` | with samples | choices, answered in the window | `Decision: <id> (<kind>)` and a `Sample:` line |
| A question put off from the sheet | the question queue | with samples | its choices | `Question put off from the question sheet: <id>` |
| A step Work shows no card for | `waiting.yours` | no, one choice | Mark it done | `Project:`, `Work item:` |
| What is handled elsewhere | `waiting.wrong`, `asks`, `branches`, `yours`, `reports` | no, it opens there | opens in Reports or Work | `Report: <id>`, or `Waiting entry: <id>, handled in Work` |

Before Discuss, only the last row had a way to chat ("Reply in chat", while work mode was off), and it is no longer listed. Every report kind offers, in the reader: Discuss (was "Reply in chat"), Delete, View saved run.

| Report | `scheduleId` | Source shown | Identity Discuss sends |
| --- | --- | --- | --- |
| A routine's run | the routine's id | Routine · its id | the report id |
| Work done in a project | `work.<project>.<lane>` | Work done · the project | the report id |
| Work mode looking for projects | `work.discover` | Work mode | the report id |
| Another session | `work.session`, `session.<name>` | Another session | the report id |
| hobkin's own | none | hobkin | the report id |
| A finished agent's report, opened from its run | `completedJobReports` | as its source | the report id. hobkin finds it only while it is in hobkin's report list too |

## Out of scope

- Editing a report's text.
- Exporting reports.

## Acceptance

- A1. Reports lists hobkin's reports newest first with title, what each found, and time. All or Unread, a type, a category of routines and a search narrow it together. They never hide an unread report that the type, the category and the search let through, and reading the open report never takes its row away.
- A2. An automatic visit default or programmatic selection does not count as a read. Explicitly clicking or opening a report, using Mark all as read, staying three seconds in an automatically opened reader, or an accepted discussion persists the read, clears the unread mark, and updates the menu count; if the host refuses a click or batch read, the unread mark is restored. Catch-up coverage clears the mark without claiming a read. Both survive restart and log rotation.
- A3. "Reply in chat" puts the report on the conversation input as an attachment, and the sent message reaches hobkin with that report.
- A4. Action items lists every waiting item with a one-line summary and its source. The tab's count equals the number of rows.
- A5. Answering an item by number, by arrows and Enter, or by typing another answer resolves it in hobkin, and it leaves the list. If the selection cannot be carried out, the desktop saves the actual choice and posts one Chat notice naming the card and the safe reason or unknown outcome. Only that card leaves the list, without marking its operation successful or repeating it.
- A6. A question that timed out of the conversation is listed here with the same choices.
- A7. Deleting a report removes it from the list and from the terminal app's list.
- A8. With nothing waiting, Action items says so in one line.
- A9. Every action item of every kind above, and every report, has one Discuss control where its other actions are: last on the right of an item's card, first among the open card's buttons, and in the report reader's toolbar. No item says "Nothing to answer here".
- A10. Discuss puts the item on the next message with its kind, its id as hobkin holds it, its title and where it came from: the routine, the project and work item, the branch and its review, the queue, the report. A report goes by its id. The context always fits what `conversation.send` takes.
- A11. Discuss keeps the words already written, moves the keyboard to the message input, and sends, answers, approves or completes nothing. The item stays open. The next message the user sends carries it, once.
- A12. Discuss works from the keyboard: `r` or `m` on an item's card or open card, as on a report, but not while typing in the answer field or with a modifier. Right reaches it on a card, and Up and Down in the open card.
- A13. A report's `<details>` block is a fold in the reader, closed unless it says `open`, with its `<summary>` as the label and its Markdown rendered inside, folds inside folds too. Any other HTML, a fold inside code, and a fold that is never closed stay text.
- A14. One important finding can appear above the conversation outside Reports and Digest. Neither showing nor dismissing it changes the unread count. It opens the source report on request, never a stale replacement.

## Proof

Formal checkpoint for A2 (sample-only local read projection): `_specs/tla/reports/ReportRead.tla` and `_specs/tla/reports/ReportRead.cfg`. `Open`, `ReadAll` and `Absent` map to `openReport` and `readAllReports`; `InitTyped`, `StepTyped` and `StepMonotone` cover membership and preservation of previously read reports. Assumes a fixed snapshot of two distinct report identities, initially unread. `ui/test/report-read-conformance.test.ts` enumerates every bounded pre-state and input, including an incompatible clearing transition. Host persistence (002-host), other report operations, and rendered unread marks remain separate proof obligations; this checkpoint does not establish a shared invariant.

Formal checkpoint for A1, shared host inventory boundary with `_specs/002-host/spec.md`: `_specs/tla/reports/ReportVisibility.tla` and `_specs/tla/reports/ReportVisibility.cfg`. `Publish` and `Display` model the host and UI filtering independently; `InitJoint`, `StepJoint` and `StableProjection` establish exclusion of nothing-new reports and idempotent composition. Assumes valid distinct rows with fixed classification; does not model timing, reconnect, ordering, the title filter, or rendering. `host/test/report-visibility-conformance.test.ts` compares both filter entry points on every bounded inventory; the existing UI host test checks the real store projection.

Formal checkpoint for A1 narrowing: `_specs/tla/reports/ReportFilters.tla` and `_specs/tla/reports/ReportFilters.cfg`. The model holds the type, the category, the search, Unread, what is read, the reports kept in the list and the open report. `InitInv` and `StepInv` establish that a category is chosen only among routines, that All keeps nothing, and that under Unread a report open and unread is kept already. `UnreadShows` follows: no filter hides an unread report the others let through. `ReadKeepsList` proves that reading the open report changes no row. Assumes three valid reports, two from routines, each alone in its category, and one from work, with the search abstracted to a subset. The scope of a single routine, catch-ups, order and drawing stay outside the model. `ui/test/report-filters-conformance.test.ts` puts the real store in every state the model reaches, takes every action from it, and compares both the next state and the rows. `ui/test/reports-unread.test.ts` covers refused reads, visits and home changes against a scripted host.

- A1. `ui/test/reports.test.ts` › "filters by kind and title"; `ui/test/reports-unread.test.ts`
Formal checkpoint for A2 reader lifetime: `_specs/tla/reports/ReportDwell.tla` and `_specs/tla/reports/ReportDwell.cfg`. `Disconnect`, `Reconnect`, `ChangeHome`, `ComeHome`, `Deselect`, `MarkAlreadyRead`, `Unmount`, `Elapsed` and `Reject` model a single reader's timer; `StepSafe` and `EmissionSafe` establish that a new read emission requires its own active connected reader, selection, and unread state. A rejected command clears the recorded bit without restarting the timer; a later link or home change can rearm it while still unread. Assumes a full dwell event and no return to a departed selection within the same watcher. `ui/test/reports-host.test.ts` exercises simulated timer and link events, including premature emission rejection and skipping already-read reports. Host acceptance and durable persistence (002-host) are separate obligations; no native timing is established.

Formal checkpoint for A2 optimistic click/batch reads and rollback: `_specs/tla/reports/ReportClickRead.tla` and `_specs/tla/reports/ReportClickRead.cfg`. `ClickMark`, `HostAcceptCurrent`, `HostRejectCurrent`, `HostAcceptStale`, `HostRejectStale`, `Snapshot`, `Reconnect`, `Disconnect` and `SwitchHome` model one listed report across explicit clicks, Mark all as read, host refusal rollback, intermediate snapshots, reconnect epochs, and home switches. `AlwaysSafe`, `AlwaysNoFalseReadAtRest`, `PreservePersisted`, `RejectRestoresUnread`, `StaleResponseHarmless` and `SwitchHomeClearsShown` establish that no false read survives at rest after a rejection or reconnect, stale responses from earlier homes cannot alter the active home, and switching homes never leaks marks. `ui/test/reports-host.test.ts` tests optimistic click read, rejection rollback, duplicate suppression, Mark all as read (and older-host fallback), and cross-home isolation.

Formal checkpoint for A2 and the read-state boundary with `_specs/069-report-catch-up/spec.md`: `_specs/tla/reports/ReportReadProjection.tla` and `_specs/tla/reports/ReportReadProjection.cfg`. `Read`, `CatchUp`, `Open`, `Glance` and `Restart` distinguish saved receipts from selection. `Checkpoint` saves only the evicted IDs and statuses in private `runtime/report-receipts.json` before `Trim` replaces the activity log. `ReadLog` reads the log first; `Refresh` combines it with the checkpoint. `PreserveRead`, `PreserveMark` and `AlwaysCountUnread` rule out downgrades and invented reads. `RefreshExact` checks the count contribution when the durable state did not change during the scan. The model assumes one report in one home, one writer, readable files and atomic replacements, not power-loss recovery or UI timing. `packages/hobkin/test/cli-telemetry.test.mjs` checks rollover, reopening and failed checkpoint writes. `packages/hobkin/test/report-read-projection-conformance.test.mjs` checks receipt sequences. `ui/test/reports-host.test.ts` and `ui/test/report-desktop-journey.test.ts` check the menu selector against host publications and a fresh CLI process.

- A2. `host/test/reports.test.ts` › "opening a report records the read"
- A3. `host/test/reports.test.ts` › "a reply carries its report"
- A4. `host/test/actions.test.ts` › "lists waiting items and counts them"
- A5. `host/test/actions.test.ts` › "an answer resolves the item", the failed selection fixtures, and the successful Chat control; runtime `test/cli-action-dismissal.test.mjs` › failed Chat delivery, generated cards, double selection and interrupted receipt/reopen. Check: click a disposable failing card in the desktop and reload.

Formal checkpoint for A5 selection lifecycle: `_specs/tla/sessions/ActionSelectionLifecycle.tla` and `_specs/tla/sessions/ActionSelectionLifecycle.cfg`. `DispatchNeedsChoice` and `NoSilentLoss` check that dispatch follows a saved choice and an unconfirmed settlement leaves a notice rather than a visible card. Assumes one card, atomic selection admission, and a successful initial receipt write; concurrent admission, actual filesystem behavior and desktop rendering are outside the model.

- A6. `host/test/actions.test.ts` › "a timed-out question is listed"
Formal checkpoint for the local A7 undo boundary: `_specs/tla/reports/ReportUndo.tla` and `_specs/tla/reports/ReportUndo.cfg`. `Remove`, `Undo`, `Expire`, `StepPartition` and `StepPermanent` preserve the exclusive listed/pending/settled partition and prevent restoring a settled report. Assumes a fixed inventory, no host refresh, and an abstract expiry event; an empty settled inbox is terminal. `ui/test/report-undo-conformance.test.ts` walks bounded real inbox traces. Host deletion and durable persistence are not established by this model.

- A7. `host/test/reports.test.ts` › "delete uses hobkin's deleted list"
- A8. check: open Action items on a home with nothing waiting.
- A9. check: open Action Items, with samples and with hobkin, and Reports. Each item's card, each open card and the report reader show Discuss.
- A10. `ui/test/actions-discuss.test.ts` › "every kind of action item is discussed by its own identity, and where it came from, as hobkin files it", "an item is discussed with everything its card says, and is told to stay open", "a context longer than hobkin's command takes is cut to fit", "a report of every kind is discussed by its own id, which hobkin looks up in its own list"
- A11. `ui/test/actions-discuss.test.ts` › "discussing an item keeps the words already written, sends nothing and answers nothing, and the next message carries it"
- A12. `ui/test/actions-discuss.test.ts` › "r, or m as on Reports, discusses the item that has the keyboard, never while typing or with a modifier"; check: Right to Discuss on a card and Up and Down to it on an open card, then Enter.
- A13. `ui/test/reports-folds.test.ts`, every test in it; check: a still render of a report with a fold, closed and open.
- A14. `ui/test/report-highlight.test.ts` checks ranking, overlap, dismissal, catch-up coverage and navigation. Check the sample sidebar and the quiet state in the window before accepting the appearance.

A7 also shares the deletion tombstone with [051-short-reports](../051-short-reports/spec.md). [`ShortReportDeletion.tla`](../tla/reports/ShortReportDeletion.tla) and [`ShortReportDeletion.cfg`](../tla/reports/ShortReportDeletion.cfg) model Ask, Accept, Discard and Delete. InitiallySafe and Preserved exclude a stored short version after deletion, including when the answer arrives late. The isolated `packages/hobkin/test/cli-short-reports.test.mjs` deletion comparator checks this invariant and rejects a deleted report with a stored summary. Assumptions: one eligible report, one process, successful filesystem operations and no ID reuse. This does not prove the live inventory or cross-process deletion boundary.

A13 is separately checked by the parser fixtures in `ui/test/reports-folds.test.ts`: nested folds, initial open state, code literals, unclosed folds and other HTML remain distinguishable. The actual native reader rendering is empirical evidence, not a theorem of the report-state models.

## Steps

- [ ] S1 (A1, A2, A3, A7). Reports: list, filters, reader, reply, delete. Client side built on sample data (2026-11-09, 31 UI tests). Left: recording reads in hobkin, the composer sending the report with the next message, and hobkin's deleted list.
- [ ] S2 (A4, A5, A6, A8). Action items: list, answer flows, empty state, the tab count. Client side built on sample data (2026-11-09); the menu badge counts the screen's own rows. Left: answers going back to hobkin.
- [ ] S3 (A9, A10, A11, A12). Discuss on every item and every report (2026-11-13): the context rules and the keys with tests, the controls on both screens. Left: the A9 and A12 checks in the window.
- [x] S4 (A13). The reader folds `<details>` with its `<summary>`. Window 167e40f. Seen only as a still render: not yet in the live window.
