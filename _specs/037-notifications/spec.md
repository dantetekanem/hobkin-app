---
{
  "id": "037-notifications",
  "title": "Notifications for what needs the user",
  "kind": "work",
  "status": "doing",
  "depends": ["012-reports-actions", "022-questions", "032-change-review", "034-durable-hobkins"],
  "updated": "2026-11-26"
}
---
# Notifications for what needs the user

## Outcome
When something needs the user and the window is not in front (it is hidden, minimized, or another app is active), the Mac shows one notification for it, from Hobkin, with a title and one line. Each thing is told once, across reconnects and restarts of the window. Ordinary notifications stay quiet while the window is in front. An explicitly approved routine may request an in-app banner instead. A click brings the window to the front and opens the place that answers it. The user can ask for permission during setup or while enabling alerts. A background delivery never prompts. Settings explains how to request or restore access.

## Decisions

### What notifies, what it says, where a click goes

| What needs the user | Title | Line | A click opens |
| --- | --- | --- | --- |
| A question on the sheet | `Hobkin asks`, or `<asker> asks` for a routine, project or session | The question's heading | The window, with the sheet up |
| A new action item | `New action item` | Its summary | Action Items, with the item open |
| A durable Hobkin waiting, not looked at yet | The Hobkin's title | How its turn ended, and that it waits | That Hobkin's page |
| A review that just became ready | `Review ready` | Hobkin's line about it | The review |

- Nothing else notifies: reports, finished runs, notices and chat lines are things that happened, except the lines Hobkin's desk levels (below).

### Routine alerts
A routine's detail offers **Can interrupt me**, off by default, and **Play a soft chime**. A report can request an alert, never authorize it or choose its sound. Routine-generated reports and questions remain available to read without automatically interrupting. The window keeps the approval, chime choice and delivery receipts separately for each home.

For an approved, enabled routine's fresh request, show a banner without moving keyboard focus when the window is in front. Otherwise send one macOS notification if allowed. A change of focus never resends it. The Mac notification offers the same three focus actions. Choosing one leaves the window in the background. Clicking the body instead opens the choices without another chime. At most one sound accompanies the selected surface, subject to the app's Sound setting and the Mac's notification settings.

For **Focus check**, “Still on task” marks this activity intentional for this block, “Snooze 30 min” silences checks for the current block for half an hour without pausing the routine, and “End focus block” ends this occurrence rather than disabling tomorrow's routine. Repeated checks of the same drift do not alert again, including after reload. A generic routine alert offers Dismiss instead.

### Lines by level (075-chief-of-staff S5)
Hobkin's desk puts a `level` on a line it lets through by itself and posts what it held as one digest. Within ten minutes of the line:

| The line | How it reaches the user | Title | A click opens |
| --- | --- | --- | --- |
| A `P0` line | A notification with the chime | `Needs you now` (`Review ready` for a review) | Chat (the review) |
| A `P1` line, which comes alone only at a pause | The nudge alone, a softer bell, with no notification | none | nothing |
| A digest | One notification with the nudge | `Digest`, then its counts | Chat |
| A `P2` or `P3` line | Nothing | | |
| A line with no level, from a Hobkin before the desk | As above: only a review that is ready | | |

- Every rule above holds for these too: told once, nothing while the window is in front, the sound only with what is told. A cue shows nothing, so it never asks the Mac and still plays after a refusal.
- A review is "just ready" for ten minutes after Hobkin's line about it. An older line in the chat is history.
- A durable Hobkin notifies once for each time it starts to wait (`waiting.since`), and not once the user has looked (`waiting.seen`).
- The words come from Hobkin's own facts, cut to one line. The notification carries no address and no command.

### One notification per thing, by its own identity
- A thing's identity is its own id in its home: the question's id, the item's id, `hobkin:<id>:<since>`, the review line's id. Hobkin shows a filed question on the sheet with the item's own id (`requestId`), so on the sheet and under Action Items it is one thing.
- The main agent's own question that the user puts off is filed again with a new id (`filePutOff`). It was told as the question, so its item under Action Items is not told again.
- The window keeps, per home, the ids it told or that the user saw with the window in front: the newest 500, in the window's storage. A reconnect, a reload and a restart of the app keep them.
- A home the window has never seen is taken as it is: what already waits is counted as told, and only what comes after notifies. Storage that cannot be read counts the same way, so nothing is ever told twice; storage that cannot be written keeps the list for the window's life.
- Something that first appears while the window is in front counts as seen, and is never told later.

### Permission
- Ask only when the user chooses [Ask for permissions](../025-onboarding/mac-permissions.md) in the Mac review or enables a routine's alerts. Launch and background delivery only read the status.
- Skipped and refused permissions leave notifications off. Do not replay those needs on a later grant. Settings points to Check this Mac when unasked and System Settings after a refusal (`NotificationsLine`). An unanswered native status is not a grant; retry the read later.
- The prompt and the refusal come from the Mac's own notification settings (UNUserNotificationCenter), which only an app bundle has. In `tauri dev` the app is a bare binary: there the plugin's own answer, always yes on a desktop, stands.

### A click
- The shell brings the window to the front, shown, not minimized and focused, and hands the window back only the notification's key. The window looks the key up in what needs the user now, and opens that thing's place through its own navigation, from a fixed list: the sheet, Action Items with an item open, Action Items, a durable Hobkin's page, a review.
- A key from another home, a key the window cannot read, or a thing that no longer waits opens nothing beyond the window. A question that left the sheet opens Action Items, where it waits.

### Where it lives
- `ui/src/features/notifications/rules.ts`: what needs the user, the words, the destinations, the Settings line. Pure.
- `ui/src/features/notifications/request.ts`: the controller: once per thing, the window in front, permission, the click. Pure, with the shell handed in.
- `ui/src/features/notifications/live.ts`: connects the controller to the host's state, Action Items and the app's navigation. The frame loads it once.
- `ui/src/lib/native.ts`: the shell's commands. Without them (a browser tab, or a shell from before this) nothing starts and the window is as before.
- The shell (`src-tauri/src/notices.rs`): `tauri-plugin-notification` sends, `notice_permission` asks the Mac, `notice_send` shows one notification, and a click emits `notice:open` with the key to the main window's webview. Both commands answer the main window's webview only.

## Out of scope
- The user's iPhone: 104-phone-notifications. An agent addresses it itself, and only while the user is away from the Mac.
- System notifications while the window is in front.
- Replies typed into a notification, grouping and Dock badges.
- Taking a notification back once its thing is answered: the plugin cannot remove one on a Mac.
- Per-kind settings for non-routine notifications.

## Acceptance
- A1. A question on the sheet, a new action item, a durable Hobkin waiting unseen and a review just ready each make one need with its title, one line and its place. Seen Hobkins, old review lines, other notices and chat lines make none.
- A2. A filed question is one need on the sheet and under Action Items. The main agent's question put off into Action Items is not told again.
- A3. Each need is told once in its home, across a reload and a reconnect. What waited in a home the window never saw is not told; what comes after is.
- A4. Nothing is told while the window is in front, and what was seen there is not told later.
- A5. No dispatch on a skipped or refused permission, then or later for that need. Settings explains how to ask or restore access.
- A6. A click opens the need's own place while it still waits, a question that left the sheet opens Action Items, and anything else opens nothing.
- A7. A change of home, connection or state during any step stops the notification, and a failure is tried again.
- A8. With the window hidden or another app in front, a question from the main agent shows a Mac notification from Hobkin; a click brings the window up with the question on the sheet. (Native patch needed.)
- A9. In a built Hobkin.app, a background need never prompts. Setup can request the Mac's permission; after “Don’t Allow”, Settings shows recovery instructions.
- A10. With the window in front, the same question shows no notification. (Native patch needed.)
- A11. A fresh `P0` line notifies with the chime, a fresh lone `P1` line plays the nudge alone, a fresh digest is one notification with the nudge, and `P2`, `P3` and old lines tell nothing. A line without a level is as before. A cue asks the Mac nothing and plays after a refusal, and nothing sounds with the window in front.

## Proof

Formal checkpoint: [`NotificationReceipts.tla`](../tla/notifications/NotificationReceipts.tla) and [`NotificationReceipts.cfg`](../tla/notifications/NotificationReceipts.cfg). `FirstContact`, `Consume`, `Dispatch` and `Retry` abstract A3–A5 and the stable-target part of A7. `InitialSafety`, `PreserveSafety` and `NoRepeat` establish receipt containment and non-repetition for stable successful dispatches, with readable persistent storage, no eviction, unique identities and atomic observation of dispatch success. This does not establish OS delivery. A successful send followed by invalidation before its receipt is saved is outside this abstraction (`request.ts:136–137`), as is a focus change after the initial front check.

Routine alert checkpoint: [`RoutineAlertLifecycle.tla`](../tla/routines/RoutineAlertLifecycle.tla) and [`RoutineAlertLifecycle.cfg`](../tla/routines/RoutineAlertLifecycle.cfg) model current alert ownership and immutable user answers across two sequential completions, with distinct finish times. Native delivery, snoozing, permission and exact block/drift identity checks are outside this abstraction.

Shared boundaries still to prove: identity and dismissal from [012](../012-reports-actions/spec.md) and [022](../022-questions/spec.md), review readiness from [032](../032-change-review/spec.md), unseen waits from [034](../034-durable-hobkins/spec.md), and levels from [075](../075-chief-of-staff/spec.md). A1–A2, A6, A11 and asynchronous A7 need further formal coverage. A8–A10 and audible A11 require built-app observations.

- A1. `ui/test/notification-rules.test.ts` › "a question, a new action item, a durable Hobkin waiting unseen and a fresh review ready each need the user once" and "what merely happened, or was already seen, needs nobody"
- A2. `ui/test/notification-rules.test.ts` › "a filed question keeps its own identity: on the sheet and under Action Items it is one need" and "the main agent's question put off into Action Items is the question it was, and is not told again"
- A3. `ui/test/request-notifications.test.ts` › "each thing that needs the user is told once, across a reload and a reconnect, and in each home" and "a home this window never saw is taken as it is: what already waits is not told, what comes after is"
- A4. `ui/test/request-notifications.test.ts` › "nothing is told while the window is in front, and what was seen there is not told later"
- A5. `ui/test/request-notifications.test.ts` › "a refusal is respected, while an unavailable shell or a dispatch that failed is tried again"; `ui/test/notification-rules.test.ts` › "Settings explains how to request or restore notifications"
- A6. `ui/test/request-notifications.test.ts` › "the listener comes before the first notification; a click opens only what still waits, and dispose removes it"
- A7. `ui/test/request-notifications.test.ts` › "home, generation, reset and closed requests invalidate pending permission checks" and "async listener, window and send steps recheck freshness; failures remain retryable"
- A8. check: after the native patch, hide the window and have the main agent ask a question. One notification shows; click it.
- A9. `ui/test/mac-permissions.test.ts` covers the passive read and explicit request with fakes. Built-app check: with notification access not yet determined, a first question while hidden must not prompt. In Check this Mac, choose Ask for permissions; refuse notifications and verify the Settings line.
- A10. check: after the native patch, with the window in front, cause a question. No notification shows.
- A11. `ui/test/notification-rules.test.ts` › "levels set how a line reaches the user: P0 with the chime, a lone P1 as a soft cue alone, a digest as one soft notification", "a review that is ready keeps its notification without a level, and follows its level with one" and "a leveled line or a digest is news only while it is fresh, and needs nobody once it is history"; `ui/test/request-notifications.test.ts` › "a refusal stops the notifications, never a cue beside them" and "a cue asks the Mac nothing, a digest is one soft notification that opens the chat, and in front nothing sounds"; `ui/test/sound.test.ts` › "what cannot wait chimes, and what can wait a little nudges: one bell, softer and shorter than the chime"; check: with the window hidden, a desk digest shows one notification and nudges. Not yet heard or seen.

## Steps
- [x] S1 (A1, A2, A5). The rules: needs, words, destinations, the Settings line.
- [x] S2 (A3, A4, A5, A6, A7). The controller, with the shell handed in.
- [x] S3 (A8, A9, A10). The window's wiring and the shell boundary, and the native patch (`notices.rs`, the plugin, the capability).
- [ ] S4 (A8, A10). The frame loads `ui/src/features/notifications/live.ts` once; apply the native patch.
- [ ] S5 (A9). Settings shows `<NotificationsLine />`.
- [x] S6 (A11). Lines by level, 2026-11-26: the rules, the cue without a notification, the nudge. Tested with fakes; not heard or seen in the app.

## Open questions
- In `tauri dev` the plugin posts as Terminal (`com.apple.Terminal`), so the name, icon, permission and prompt are Terminal's, and a click may also bring Terminal forward. Only a built hobkin.app posts as Hobkin.
- The plugin sends through NSUserNotificationCenter while the permission is read from UNUserNotificationCenter. That the Mac applies the one switch to both is expected from its settings, and is to be seen in a built app.
