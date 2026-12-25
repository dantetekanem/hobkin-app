---
{
  "id": "105-phone-conferences",
  "title": "Read Conference Room on the paired iPhone",
  "kind": "work",
  "status": "done",
  "depends": ["102-remote-messaging"],
  "updated": "2026-12-25"
}
---
# Read Conference Room on the paired iPhone

## Outcome
The paired iPhone can follow a live conference and read earlier ones without opening the Mac window. The phone cannot take part, control a room or change its history.

## Decisions
- The encrypted `voice_grant` adds `conferences-1` when the bundled Conference Room is running and the phone has `agents_read`. No new controls. Both lists use the checkpoints, frames, flow control and lease of 102. An unavailable or deleted list answers `gone`.
- `conferences` lists `{key,id,title,goal,status,createdAt,revision,members?}` oldest first. Times are Unix milliseconds, names are for display, and IDs are the journal's lowercase UUIDs. `conference/<id>` holds `{key,id,kind,by,text,at?}` in time order. The latest digest is `summary`, settled results are `outcome` and the room's report is `report`.
- Default to the latest 300 rooms and 100 discussion lines. The index covers the latest 1,000 rooms. Each of up to four open detail lists keeps the newest 1,000 items or 2 MiB of JSON, whichever is smaller; an individual text ends at 512 KiB. When opening a fifth room the least recently served room stops following. A long detail answers `start: false`.
- Use committed changes and replay from the running integration. Never send a whole room, file grant, draft, sealed opening, uncounted vote, private activity or project path. A digest that could carry a secret ballot stays off the phone.

## Out of scope
- Writing, starting work, loading an integration, polling the journal, or sending any conference in the global window snapshot.

## Acceptance
- A1. New list reads require a live agents grant and the enabled integration, including after a pause, removal or reconnect. Other phones still use the existing protocol.
- A2. The phone receives bounded, redacted public discussion and results, not private journal data, and only sees ballots once counted.
- A3. A phone sees a new contribution and summary without asking again. Earlier conferences survive a restart; deleted ones disappear. Unrelated changes do not reread the journal.

## Proof
- A1. check: `hobkin proof check` holds and counts for `_specs/tla/remote/PhoneConference.tla` and TLAPS proves the model's invariants. TLC checks three versions of one room. The model checks admission of a new patch, not delivery of a patch already in flight (102). `host/test/remote-messaging.test.ts` covers the encrypted grant and scope checks.
- A2. `integrations/conference-room/test/phone.test.ts` › "only public words reach the phone, and ballots wait for the count"
- A3. `integrations/conference-room/test/bundled.test.ts` › "the bundled switch gates invitations and native activity, protects a live meeting and keeps its history"; `integrations/conference-room/test/phone.test.ts` › "an open room follows committed speech and summaries without polling the journal"

## Steps
- [x] S1 (A1). Model access and cache invalidation.
- [x] S2 (A1, A2, A3). Add the followed lists, public projection and enabled integration path.
