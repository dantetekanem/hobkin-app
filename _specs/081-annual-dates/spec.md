---
{
  "id": "081-annual-dates",
  "title": "One routine for annual occasions",
  "kind": "work",
  "status": "doing",
  "depends": ["010-routines"],
  "updated": "2026-11-29"
}
---
# One routine for annual occasions

## Outcome
A single “Family presents” routine can remind someone to buy birthday gifts, plan for Brazilian Children’s Day on October 12, and get separate Christmas presents. Each occasion has its own advance notice. Nothing runs on days without a reminder due.

## Decisions
- Create through the existing New routine conversation. Ask for missing dates rather than guessing. Write one native file in `routines/annual/`. One instruction, timezone, local `at` time, switch and history serve all its rows. No window or list of times.
- Each `events` row contains a stable unique `id`, a single-line `label`, a recurring `date` (`MM-DD`), and integer `daysBefore` (0–365). Accept 1–100 rows. Conversational weeks become seven calendar days each. IDs, not names, distinguish rows; changing the label, date or lead preserves the ID. An example row: `{"id":"children","label":"Children’s Day gifts","date":"10-12","daysBefore":21,"scheduledSince":"2026-01-01T00:00:00.000Z"}` → Sep 21.
- In detail, list and edit rows inline: occasion, month/day, days before. Add/remove rows; Save validates the whole list before replacing it; Cancel changes nothing. Show the routine time and timezone. Keep existing create/edit behavior for other cadences.
- Subtract calendar days in the routine zone, including across New Year. Feb 29 occurs only in leap years. Reuse wall-clock scheduling rules: first instant at an ambiguous time; skip a nonexistent time. Forecast by occasion year, not a 62-day scan.
- Each occasion has a distinct run identified by routine, event ID and **occasion year**. Due rows at the same instant run one at a time, ordered by reminder instant then ID. Scheduled context identifies only the selected occasion (label, occasion date, reminder date, lead); manual Run now uses ordinary routine instructions and consumes no occurrence. Persist the occurrence identity at admission; edits/restart/repeated ticks cannot repeat it while its receipt exists.
- If Hobkin is offline, busy or held, an unadmitted reminder is still useful through the end of the occasion’s local day. Never replay reminders whose scheduled instant precedes or equals initialization or re-enable. Keep native pause/hold/failure behavior. History is per routine; the run carries the occasion details it started with.
- Annual creation must stamp `enabledAt` with the creation instant (also for direct setup-file creation); reject an annual definition without it. Each row stores `scheduledSince`, the ISO timestamp of creation or last rescheduling. The save path owns these cutoffs: new row, date/lead change or change of routine time/zone → stamp affected rows at save; rename/reorder → retain; reject stale edits using expected definition. Direct file writers must follow the same stamping contract. Eligibility is strictly after all applicable cutoffs; adding or moving a reminder into the past does not trigger catch-up. An admission follows its ID and occasion year even if subsequently moved.
- Both due selection and snapshot next-run skip admitted event/year keys, never equal timestamps. A late pending row advertises its original reminder instant as overdue. During a hold show held until release; forecast eligibility at release, skipping anything expired then. After release admit oldest eligible first. Include annual rows in definition comparison so edits invalidate stale deletes and release definition-bound holds. Manual admissions leave all annual keys alone.
- Each calendar entry has its own event/year key and occasion label, even when times coincide. The seven-day timeline shows calendar slots, not fictitious slots at catch-up time; overdue/held state belongs in next-run detail. Forecast leap years without scanning every day; seven-day and per-date projections match actual reminder dates.
- Screens that show scheduled times use reminder dates, not occasion dates. A seven-day view includes only reminders in that range. Never seed personal dates or create a live family routine as part of building this.

## Out of scope
External calendars, birthday lookup, purchasing or contacting anyone, movable holidays, multiple reminders per row, and changing existing cadences. No publish or deploy in build mode. Undo by reverting the implementation; existing routines need no migration.

## Acceptance
- A1. One valid annual file loads; unknown fields, duplicate IDs, invalid dates, invalid leads, incompatible schedule fields or an empty list fail without changing the file. Two Christmas rows are valid.
- A2. The runner forecasts and admits a January occasion in December and a leap-day occasion beyond the monthly forecast horizon, with calendar-day arithmetic across DST.
- A3. Two reminders at one instant both run, with their own occasion in context; restart, reorder, rename and manual runs do not double-admit or lose one. Pausing stops dispatch; enabling does not replay earlier slots. Create/add/reschedule after the reminder instant: no retroactive run. Rename/reorder without rescheduling: pending catch-up survives.
- A4. A missed reminder runs on return while the occasion is still current, but never after it. Existing native and compatibility routines retain their rules.
- A5. A user can create one annual routine through setup, then view, add, edit and remove named occasions in its detail. The saved file reloads. Two simultaneous calendar entries have distinguishable labels/keys. A notice beyond 62 days appears as next; overdue shows original time; a held reminder still eligible at release runs then, not twice.

## Proof
- A1. `packages/hobkin/test/cli-annual.test.mjs` › annual mutations validate before writing and stamp only added or rescheduled rows.
- A2. `packages/hobkin/test/cli-annual.test.mjs` › annual forecast uses valid occasion years and subtracts calendar days in the routine zone.
- A3. `packages/hobkin/test/cli-annual.test.mjs` › late same-time occasions serialize and survive restart; manual run consumes neither. Uses a real runner and reopened runtime with a recording harness.
- A4. `packages/hobkin/test/cli-annual.test.mjs` › hold release admits still-useful catch-up once and skips expired occasions.
- A5. `host/test/routines.test.ts` › annual occasions save through the host, preserve distinct calendar slots and reject stale drafts. `ui/test/routines-timeline.test.ts` checks same-time labels and far forecasts. Manual check remaining: open the detail on a fictional routine, add and remove a row, save and reopen it; verify Cancel discards a draft.

A1 executable evidence: `packages/hobkin/test/annual-validation.test.mjs` checks accepted and rejected occasion data without invoking a runner. `packages/hobkin/test/annual-file-validation.test.mjs` checks actual disabled fictional file loading, incompatible fields, unchanged bytes after invalid edits, valid edit reload and stale draft rejection. This also covers the file portion of A5; native editor interaction remains unverified. `_specs/tla/routines/AnnualFileValidation.tla` and `.cfg` model atomic valid/rejected edits of a disabled fictional file, abstracting away validation predicates. The file tests exercise those predicates and preservation on rejection. `ui/test/annual-date-display.test.ts` verifies accepted and rejected fictional snapshot shapes reaching the detail view; it does not simulate clicking Save or Cancel.

A2 partial executable evidence: `packages/hobkin/test/annual-calendar.test.mjs` checks reminder-date arithmetic across December/January, leap-century exclusion and the spring DST weekend using a UTC calendar projection. The existing runner forecast test checks Toronto wall-clock arithmetic; execution is not covered by the passive projection test.

A3/A4: the runner tests listed above are the intended lifecycle checks; no formal joint admission invariant is established here. `RoutineSchedule.tla` covers the generic switch and schedule shape, not annual occurrence identity or delivery.

A5 partial model: `_specs/tla/routines/AnnualCalendarIdentity.tla` and `.cfg` check distinct calendar keys for two IDs, two labels and two years. `ui/test/routines-timeline.test.ts` compares all eight bounded states against the displayed projection and rejects a collapsed ID. This model does not cover delivery, date arithmetic, persistence or the native detail editor.

## Steps
- [x] S1 (A1). Extend native routine format and validation.
- [x] S2 (A2, A3, A4). Resolve annual occurrences, admit by event identity and pass occasion context.
- [ ] S3 (A5). Connect setup prompt, native mutation, durable run snapshot, host registry/handlers, UI decoder/store/detail, timeline/list and CLI cadence displays.
- [ ] S4 (A1, A2, A3, A4, A5). Verify the candidate with focused checks on the project’s supported Node version.
