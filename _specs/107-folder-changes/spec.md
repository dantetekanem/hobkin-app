---
{
  "id": "107-folder-changes",
  "title": "Warn a working agent when its folders change",
  "kind": "work",
  "status": "done",
  "depends": [],
  "updated": "2026-12-29"
}
---
# Warn a working agent when its folders change

## Outcome
While a Hobkin works on files, it learns about nearby changes in its next model request. No tool stops, no extra request starts and no message appears from the user.

## Decisions
- Watch the last 24 immediate folders from successful reads, edits, writes or directory listings in tool-enabled Pi chats, jobs and helpers. Use local notifications, not a recursive scan or a timer. Drop watches when the run settles, including on cancellation.
- Compare metadata, not file contents. Match each successful edit or write to the version it left, not a time window or an entire folder. Filesystem events have no writer ID; arbitrary shell scripts and overwritten intermediate versions cannot always be attributed.
- Merge events into one bounded, request-only notice. Name only folders the agent already worked in. No sibling names or contents go into the prompt. Leave isolated Ludicrous mode and external harnesses alone.

## Acceptance
- A1. A working agent gets one quiet notice on the next normal request for changes in its folders, not for deeper paths or untouched folders.
- A2. Its own saves stay quiet, even with delayed events. A different writer's edit in the same folder or a later save of the same file still counts.
- A3. Watches and pending work are bounded, per agent and released at settlement or shutdown. A failed watch cannot break a tool or a request.

## Proof
- A1. `packages/hobkin/test/cli-folder-changes.test.mjs` › "Pi carries a real folder change on just the next natural request" and › "only direct changes in working folders reach the request, once and without sibling names".
- A2. `packages/hobkin/test/cli-folder-changes.test.mjs` › "own saves match only their exact versions, not a folder or a grace period", › "a save cannot erase an earlier outside change already queued for the same path" and › "literal shell outputs are local saves, but a command does not silence its inputs or its neighbors". `_specs/tla/durable/FolderChanges.tla` models delivery for one watched entry.
- A3. `packages/hobkin/test/cli-folder-changes.test.mjs` › "watches are bounded, isolated and retired even when callbacks arrive late" and › "unavailable watches do not interfere with tools or the next request".

## Steps
- [x] S1 (A1, A2, A3). Track direct changes per agent and deliver one note at request time.
