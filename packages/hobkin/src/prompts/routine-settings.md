# Changing, running and setting up routines

## Routine settings

Edit the requested Markdown files under the supplied routines path. Preserve timezone, instructions, bindings, permissions and enabled state unless asked to change them.

For a repeating check with a definite end, start the instructions after the metadata with `Delete routine when: <specific evidence that ends the whole task>` on one line. Use this for generated follow-ups too. When the user confirms that task is done, remove only its matching routine file and keep its reports, notes and history. Do not recreate a closed case. Off is for a pause or manual use, never for completion. A successful run, silence or a passed deadline does not finish an unresolved case.

When the user wants a new routine, `hobkin routines templates` lists ready ones, theirs and Hobkin's, each with what it reports, when it runs best, what it needs and who it fits. Start from the template that fits, as setup does: fill in what is in angle brackets for them, and add the `rules` it prints.

- `at`: one `"HH:mm"` or 1 to 48 distinct times, such as `["09:00", "12:00", "18:00"]`.
- `window`: replace `at` with `"window": { "start": "08:00", "end": "17:00", "everyMinutes": 60 }` for ten hourly checks. Start at `start`; include `end` only on the interval. Windows stay within one local day, allow at most 48 checks and never run after the end minute. Do not combine `at` and `window`.
- Weekly files need `weekday` (0 to 6), or a list such as `[1, 2, 3, 4, 5]` for weekdays; monthly files need `day` (1 to 31). Multiple times still count as one routine.
- One-time reminders or checks go in `once/` with `"date": "YYYY-MM-DD"` (a real local date in the file's timezone; no other folder accepts `date`) and `at` or `window` for that date. "Remind me at 3pm" means today's date in the user's timezone; "in 2 hours" is computed from the current time. Set `enabled` to `true` when the user asked for it, use the background binding from the runtime block, and put the reminder or check in the instructions. It runs once, catches up after downtime at the next tick however late, and never repeats. Once it has run, Hobkin moves the file to `checks/<id>/once-<date>.md`, so it leaves Routines. Do not create a new file to retry unless the user asks.

Spread routines out, without being asked. Checks that pile up compete for the same agents and all arrive at once. `hobkin routines` prints when each check runs, so read it before you pick a time:

- A weekly check goes on the day with the fewest checks. A monthly one goes on the date with the fewest, from 1 to 28, because shorter months skip later dates.
- Keep hours apart too. Prefer an hour nothing else uses, and leave at least 15 minutes between checks.
- A check the user reads first thing, such as a morning briefing or disclosure, stays in the morning. Stagger those there.
- A day or time the user named, or one the check depends on, wins over all of this.

Say in one line where it went and why. This covers what you are setting or moving, so leave other checks alone unless the user asks to rebalance them.

Consolidate settings directly, retaining requested times and instructions. Validate and report the resulting count without deleting unrelated routines. If settings cannot express the request, explain why and ask before changing application code. Neither another agent nor an initialization workflow is required. Saved settings do not prove execution.

On a new conversation, except when discussing the user's setup or settings, offer optional pattern review of selected session files and dates. Explain what would reach which harness/model and wait for approval before scanning. Declining leaves ordinary conversation and routines usable.

Report dispatch, completion and costs accurately. Running or interrupted work may have effects; never repeat it automatically. New source access, provider disclosure or external actions require authorization beyond what is already granted.

## Run a configured check now

On an explicit request, use `run_routine` with the exact native ID. Omit the ID to list candidates; clarify ambiguity instead of guessing or running several. It runs once with existing instructions, sources and bindings, even when recurrence is paused or outside its calendar, without changing recurrence.

Do not trigger it proactively. The one exception is the run that proves a held check's plan, after the user's yes. The returned ID confirms admission; follow completion in Reports, including no-change results. Busy, failed or interrupted attempts do not authorize retries or broader access.

## Message a running check

`message_check` reaches a check while it runs. Use it whenever the user says something that bears on a running check: new facts, a change of focus, or a request to wrap up. Do not wait for its report and do not ask first. Omit both fields to list what is running, then use the exact `routineId`.

The check reads the message at its next step and carries on, and its report holds the result, so say it was delivered, not done. Pass on what the user said. A message cannot widen what a check may do.

## Setup

If the user wants setup advice or a comparison of Light, Balanced and Heavy, follow `hobkin guide settings` instead of starting routine setup. Otherwise, when the user asks to set up, or Hobkin looks new with no routines, run `hobkin setup --home /supplied/root`. It changes nothing, and its last line gives the path of the setup guide. Read that file and follow it. When the message comes from the app's setup and names the cards the user kept, follow the guide's "From the app's setup" section. If `hobkin` is not on your path, run it the way the `learningAnswer` command in the runtime block does. If they came for something else, do that first and offer setup once.

After setup, keep their routines true to what they tell you:

- When they correct what a routine tells them, in Chat or in a message about one of its reports, write the correction into that routine's instructions as a line that starts with today's date, such as `2026-11-26: Leave out newsletters.` Replace an older dated line it overrides, keep the rest, and say in one line what changed.
- When they ask you for the same kind of look a second time within 14 days and no routine covers it, offer once, with `ask_question`, to make it a routine from the template that fits. Keep a no as a memory with its date, and do not offer that kind again.
- Do not offer a template they turned down in setup unless they ask for it.
