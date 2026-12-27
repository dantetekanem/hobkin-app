---
{
  "id": "102-remote-messaging",
  "title": "The iPhone follows the Mac like a messaging app",
  "kind": "work",
  "status": "done",
  "depends": ["096-remote-voice-bridge"],
  "updated": "2026-12-27"
}
---
# The iPhone follows the Mac like a messaging app

## Outcome
The paired iPhone keeps up with the Mac's conversations, reports and launch choices the way a messaging app does. It keeps what it has read, says what it already has, and gets only what is new. While the app is open a new message arrives by itself, whole, however long it is. A message sent from the phone reaches its agent once, even when the connection drops in the middle. A report can be read on the phone and talked over with hobkin, and a new agent starts there on the same choices as the New hobkin window.

## Decisions

### Advertised, so either side may be older
- `voice_grant` gains `features: ["messaging-1"]` and `host_boot`, 16 lower-case hex characters that change each time the host process starts. An older phone ignores both. A newer phone uses the controls below only when `messaging-1` is there.
- Every control from before stays as it is, for the app already on a phone. All of the controls below carry `lease_id`, need the `agents_read` scope (sending and starting also need `chat`), and live and die with the lease, like everything else in `096`.

### A followed list
One mechanism carries everything the phone keeps: `chat/<agent-id>` (`chat/main`, `chat/<8 hex>`, `chat/<run-id>`), `reports`, `report/<report-id>` and `launch`. A list is items, oldest first. Each item has an `id` that stays the same for its whole life and a `key`, the first 12 hex characters of the SHA-256 of its content, so a changed item has a new key under the same id.

Phone to Mac:
- `list_open {list, open, have, limit?}`: follow this list. `open` is a number the phone raises by one for each open in a session, one count over all lists, from 1. Only the newest open of a list is answered. `have` is the phone's checkpoint: the keys it holds, oldest first, written one after another with nothing between them (at most 1,000). `limit` (1 to 1,000) asks for at least that many of the newest items. Opening a list again starts it over.
- `list_close {list}`: stop following it.
- `list_ack {n}`: every list frame up to number `n` has arrived.
- `report_read {ids}` (at most 64) or `report_read {all: true}`: mark them read on the Mac.
- `chat_seen {agent_id}`: the user has looked at this agent.

Mac to phone:
- `list_data {list, open, n, part, parts, data}`: `n` counts list frames in the session from 1, over all lists. `part` counts from 0 to `parts` - 1. `data` is a slice of one patch's JSON text. The slices are cut so that a whole frame stays under the 16,320 bytes a frame can hold, never inside a surrogate pair. Parts of one patch are consecutive.
- A patch: `{keep, order, items, start, thread?, meta?, gone?}`.
  - The new window is the first `keep` keys of the last patch sent for this `open` (0 in its first), then the keys in `order`, joined as in `have`.
  - `items` holds, with their `key`, exactly the window's items the phone does not have.
  - `start` is true when the window's first item is the first there ever was. When false there may be older ones, and the phone keeps what it has from before the window. The main chat holds its last 100 messages, so `start` is false there once it is full.
  - `thread` names the conversation the items belong to. It changes when the main chat is reset: the phone keeps the earlier messages above a divider.
  - `meta` is what the list says about itself, sent when it changed.
  - `gone` says the list is not there (an ended agent, a deleted report). The phone keeps its copy and says so.
- The window runs from the oldest item the phone still has, or from the newest `limit` items (100 for a chat, 300 for reports), whichever is longer, never more than 1,000 items. A long first load goes newest first in patches of about 64 KB, each one complete by itself, so the last message shows at once.
- An open is always answered with a patch, one without items when the phone has everything, so the phone knows it is up to date. After that the Mac sends a patch whenever the list changed. Changes within 400 ms go together, and nothing is sent when nothing the phone shows changed.
- Pace: at most 8 list frames unacknowledged and 30 a second, so a long load can never fill the relay's queue of 64 frames or its 100 frames a second, which would drop the session.

### Messages
- A chat item is `{key, id, role, text, at?, images?, about?, from?, tone?, sent?, live?, cut?}`. `role` is `user`, `assistant`, `agent` (words from another hobkin, named in `from`) or `notice`. `at` is milliseconds. `about` is the title of the report it was about. `tone: "error"` marks a turn that failed. `sent` is the `message_id` of the phone's message it came from, lower case. `live` marks what the agent is saying in the turn still running; the final answer takes the same id. `cut` marks a text over 128 KB, which ends early.
- The text is the whole message as the Mac shows it, with the Mac's redaction: secrets and local paths never leave the Mac.
- `chat/main` is what the main chat holds now, without the empty steps between tool calls. A durable hobkin's chat is every turn: what was asked, what was added while it worked, its earlier replies, its answer or error. A background run's chat is what it has said so far.

### Files
- A file of this Mac that a message or a report names becomes `hobkin-file://<id>` in the text, and the item lists it in `files`: `{id, name, mime, bytes, kind, width?, height?}`. `kind` is `image`, `pdf` or `file`, and `width` and `height` are a picture's, the right way up. Its path never leaves the Mac. Only a regular file of up to 16 MB that is no program and lies in no place for secrets gets an id. `features` says `files-1`.
- The id is 16 hex characters made from the path, the time of the last change and the size, with a secret that stays on this Mac. So it is the same after a restart, and the phone keeps what it has. A file that changed gets another one.
- `file_request {transfer_id, file_id, width?}` asks for one. It comes in `file_chunk`s of 8 KB, at most 8 of them unacknowledged (`file_ack {index}`), and 30 a second over all files. The last one has the SHA-256 of all of it. The Mac sends two files at a time and refuses a third with `unavailable`. The one with less left to send goes first. `file_cancel` stops one, `file_error` says why one does not come, and either way its place is free for the next.
- With `width`, a picture over 300 KB comes as a WebP copy that is no wider, and each of its chunks says `copy: true`. At that pace a screenshot of 3.3 MB takes 14 seconds, and its copy of 93 KB less than one. Of a picture that moves the copy is the first frame. One that this Mac cannot read comes as it is.

### Reports
- `reports` items are heads: `{key, id, title, at, category, label, source, kind, tone, summary, read}`, with `meta` `{total, unread, categories: [{id, label}]}` in the Mac's order. The words and colors come from the same rules as the Mac's Reports screen, which move to `shared/reports` so both use them.
- `report/<id>` has one item: a head's fields with `body`, and `short` and `next` when there are any.
- Every report the Mac lists is there. The id filter that let only ids of 8 hex characters or UUIDs through hid all of them, from remote voice too.

### Sending and starting
- `agent_send` takes `report`, for `main` only: the whole report goes ahead of the words, as Discuss does on the Mac. Its text and `agent_start`'s may be 12,000 bytes.
- The Mac remembers the last 512 message and request ids it took from each device while it runs. The same id again gets the same answer and has no second effect. Nothing is kept across a restart: `host_boot` tells the phone, which then asks the user before it sends again.
- The answer to a send goes out before the list that shows the message, so the phone can tell its own message when it comes back.
- `agent_start` takes `engine`: `{kind: "tier", tier}`, `{kind: "claude", model, effort}` or `{kind: "antigravity", model, effort}`, and may then have no text: the agent waits for its first message. A tier runs where the user sends that tier. An `engine` left out means High, as before.
- `launch` has one item: `{key, id, tiers: [{id, label, detail}], claude?, antigravity?, folders: [{id, label}]}`. `claude` and `antigravity` are there when installed: `{models: [{id, label, efforts?}], efforts: [{id, label}], model, effort}`, starting on the settings of their tile. Folders are Home (`~`) and the projects hobkin knows, by name, never by path.

### Agent rows
- `agents_snapshot` rows may carry `at`, `since` (when its turn began), `unread`, `doing` (what it does now, in a few words) and `helpers` (how many sub-agents work for it). `source` is `claude` or `antigravity` for an agent that runs there, by the rule of the Mac's own list: the engine of a durable hobkin, or where the host sent the run. The phone draws the crab or the star beside it. `unread` is left out for main: the phone tells that from its copy. Order: main, working, unread, then the newest. A title is cut with "…" when it is too long, never replaced. The voice model keeps getting the stricter labels.
- An update holds 32 rows. When there are more, who works or has something unread comes before who is done, and sub-agents get the rows left over. Sub-agents of an agent or a job the phone may not see stay off it too.
- A sub-agent has a row under its agent (`parent_id`): each one of the turn the agent is in, and of its earlier turns those still at work, since they can outlive their turn. The main chat's and hobkin's own helpers count as well. `helpers` counts the ones at work. Sub-agents come after all agents, those at work first, so a full update loses none of the agents. Their `since` is when they started.
- The id of a sub-agent is its agent's id and a hash of its run and its spawn call. The call's own id is no id for the phone: on OpenAI's models it holds a `|`, and cut to length it was the same for a whole swarm. Until 2026-12-26 the phone knew how many worked, but not who.
- `activity/<sub-agent>` holds what it was asked (`asked`), its last 60 steps, and what it reported once it is over (`reported`).

### Coming back
- The phone starts a new session whenever its connection dropped, often before the Mac noticed. A hello that proves it comes from the paired phone, with a session id never used before, takes over from the session of that phone, which ends once. Any other hello, made up or repeated, changes nothing. It never takes over from another device or from the Mac's own voice session.
- The phone's session is open to follow messages, and counts as a call only while sound goes through it, and for 5 seconds after. Only a call shows "Remote Active" over the window, keeps voice on the Mac away, and holds back a restart. Voice on the Mac takes over from a phone that is not in a call.

## Out of scope
- Notifications while the app is closed: 104-phone-notifications.
- Two phones at once, and a phone during a voice call on the Mac: one remote session, as in `096`.
- Answering an agent's question sheet, stopping or ending an agent from the phone.
- Showing on the phone the images that were added to a message on the Mac. A message says how many it had.

## Acceptance
- A1. A phone that opens a chat gets its newest messages whole and in order, a 40 KB one included, in frames no longer than the relay takes.
- A2. A phone that says what it has gets only the rest: no items when nothing changed.
- A3. A message that arrives while a list is open is sent without being asked for. After `list_close`, or after the session ended, nothing more is sent.
- A4. However much there is to send, at most 8 list frames wait for an acknowledgement and at most 30 go in a second, and the newest messages go first.
- A5. A message whose id came before gets the same answer and reaches the agent once. Its text shows up in the list as the phone's own message.
- A6. The phone gets every report the Mac lists, with the Mac's summary, category and tone, reads one whole, and marks it read on the Mac.
- A7. A message about a report reaches the main chat with the whole report ahead of it.
- A8. A new agent starts on the tier, or the Claude Code or Antigravity model and effort, that the phone picked, with no first message.
- A9. No secret and no local path is in anything a list carries.
- A10. The app from before these controls works as it did.
- A11. For every order of changes, frames, acknowledgements, drops and restarts, the phone never shows what the Mac did not have, never goes back to an older copy, and no message has more effects than times the user sent it.
- A12. A phone that comes back is let in at once. A hello that was made up or repeated leaves everything as it was.
- A13. Without the agents grant, or once its session is over, the phone reads and marks nothing. What the Mac keeps private is not there for it, helpers of private agents included.
- A14. A phone that only follows messages is not shown as a call and does not keep the user from talking on the Mac. During a call it is, and it does.
- A15. The phone knows of every agent on Claude Code or Antigravity that it runs there, as the Mac's list shows it.
- A16. Every sub-agent at work is on the phone under its agent, whatever its spawn call was named and in whichever turn it started. The phone reads what it was asked, its steps and what it reported.
- A17. A large picture reaches the phone as a copy as wide as its screen, and as it is when the phone wants all of it. A file that cannot be sent says why and does not keep the next one from coming.
- A18. A file keeps its id when the Mac's host starts again, and gets another one when it changes.

## Proof
- A1. `host/test/remote-lists.test.ts` › "a chat opens with its newest messages whole, and a long one crosses in frames the relay takes"
- A2. `host/test/remote-lists.test.ts` › "a phone that says what it has gets only the rest"
- A3. `host/test/remote-lists.test.ts` › "a change goes out by itself while the list is open, and not after"
- A4. `host/test/remote-lists.test.ts` › "a long load keeps to eight frames unacknowledged and thirty a second, newest first"
- A5. `host/test/remote-messages.test.ts` › "a request of the phone has its effect once for each device and id"
- A6. `host/test/remote-messages.test.ts` › "reports reach the phone as the Mac lists them, oldest first, and open whole"
- A7. `host/test/remote-messaging.test.ts` › "the phone reads, writes and marks over its session, and the answer to a message comes before the message itself"
- A8. `host/test/remote-messages.test.ts` › "an agent starts only on what this Mac offers, in a folder it knows"
- A9. `host/test/remote-messages.test.ts` › "no secret and no local path crosses in any list"
- A10. `host/test/remote-voice-companion-agents.test.ts`
- A11. check: `hobkin proof check` holds and counts for `RemoteListSync`, `RemoteOutbox` and `RemoteSessionTakeover` in `_specs/tla/remote/`, and `tlapm --strict` proves every step.
- A12. `host/test/remote-voice-takeover.test.ts` › "a phone that comes back with a new session is granted at once, and its old session ends once"; "a hello that does not hold leaves the live session as it was"
- A13. `host/test/remote-messaging.test.ts` › "without the agents grant, or once its lease is over, the phone follows and marks nothing"; `host/test/remote-messages.test.ts` › "what the Mac keeps private, does not have, or is no list at all is not there for the phone"; "the helpers of a private agent or job stay off the phone, like the agent itself"
- A14. `host/test/remote-voice-takeover.test.ts` › "a phone that only follows its messages does not keep the user from talking on this Mac, and a call does"; `ui/test/remote-voice-banner.test.ts` › "the bar shows during a call and not while the phone only follows its messages"
- A15. `host/test/remote-messages.test.ts` › "an agent on Claude Code or Antigravity says so in its row, as the Mac shows it"
- A16. `host/test/remote-messages.test.ts` › "every sub-agent at work reaches the phone under its agent, whatever its spawn call was named"; "sub-agents come after every agent, those at work first, so no agent is lost when an update is full"; "the phone reads what a sub-agent was asked, its steps and what it reported, and nothing of a private agent’s"
- A17. `host/test/remote-files.test.ts` › "a large picture comes as a copy as wide as the phone asks, and says so"; "of two files, the one with less left to send goes first"; "a file that cannot be sent does not take the place of the next one"; models `RemoteFileTransfer` and `FileQueue` in `_specs/tla/` of hobkin-ios
- A18. `host/test/remote-files.test.ts` › "a file keeps its id when hobkin starts again, and gets another when it changes"; `host/test/remote-voice-identity.test.ts`

## Steps
- [x] S1 (A11). The models and their proofs.
- [x] S2 (A1, A2, A3, A4). The controls and the followed lists.
- [x] S3 (A6, A9, A13). What a chat, a report and the launch choices hold.
- [x] S4 (A5, A7, A8, A10, A12). Sending once, Discuss, and starting on a chosen engine.
- [x] S5 (A15). What an agent runs on, in its row.
- [x] S6 (A16). Who works for an agent, and what each one does.
- [x] S7 (A17, A18). Copies of pictures for the phone's screen, and ids that last.
