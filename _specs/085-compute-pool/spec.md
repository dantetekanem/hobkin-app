---
{
  "id": "085-compute-pool",
  "title": "Compute pool",
  "kind": "work",
  "status": "draft",
  "depends": [],
  "updated": "2026-12-01"
}
---
# Compute pool

## Outcome

From Hobkin on a Mac, the user can delegate work to other computers they own and get the results back in the conversation or work item that asked for them. One Linux VM on Proxmox is enough to start. With ten eligible computers offering one slot each, ten independent tasks can run at the same time, one per computer. Ordinary delegation is the first use case. Ludicrous mode can use the same pool later without owning it.

## Decisions

- A machine joins only after the user pairs it. Hobkin shows its name, whether it is reachable, which projects and tools it can run, and how many slots are occupied. One slot means permission to run one task. The user sets the limit per machine; it is shared across callers.
- Proposed placement: existing work stays local by default. When delegating, choose a named machine or **Any available machine**. A pinned job waits for that machine. An unpinned job waits if no eligible slot is free. Show the reason rather than silently changing the destination or the requested tools.
- Hobkin assigns a job ID before dispatch. The request names the task, permitted tools, project and exact input revision when it needs code. The worker runs as an unprivileged user in its own workspace. If the task needs uncommitted Mac files or a Mac-only tool, say so before sending it to Linux.
- Each worker owns its Pi execution and persists its job and result locally. Use Pi Durable for the worker's execution record; never mount the Mac's live Hobkin database on another machine. The caller sees the assigned machine, status, output or failure, and any patch against the input revision. Returning a patch does not apply or publish it.
- Losing contact means the outcome is unknown. Hobkin reconciles the same job ID on reconnect before retrying; it does not send a second copy elsewhere. A cancel request stays pending until the worker confirms the task stopped or reports that it already finished.
- Pairing authorizes an authenticated connection, not access to every project. Send work only to a machine trusted for that project. Keep model credentials on the machine that needs them; do not copy the user's home, credentials or integrations into a job. Removing a machine blocks new assignments.

## Out of scope

Combining memory or CPU across machines for one indivisible task; hosting a language model; raising a provider's rate limits; renting cloud machines; changing Ludicrous mode's planning, roles or approval rules.

## Acceptance

- A1. With no machines paired, existing local delegation works unchanged. After pairing a Proxmox VM, the user can send it one ordinary Pi task and read the result in the originating conversation without opening Ludicrous mode.
- A2. Ten eligible machines with one slot each run ten independent jobs concurrently on ten distinct machines. An eleventh waits and starts when a slot opens.
- A3. A job pinned to an offline machine waits for it. An unpinned job requiring a tool that no available machine has explains what is missing and does not start.
- A4. Given a task authorized to edit a fixture at revision R, the worker returns a patch against R. The Mac checkout and upstream branch remain unchanged.
- A5. Disconnect after a worker accepts a job. On reconnect the caller sees its actual outcome under the original ID, with one execution and one result. An unacknowledged cancel never appears as a confirmed stop.
- A6. An unpaired or revoked machine receives no new job. A paired machine without permission for a project receives neither its task brief nor its source.

## Proof

- A1. check: delegate locally, then pair a Linux VM with one slot and ask Pi there to report the hostname and project revision. Compare both to the VM and inspect the result on the Mac.
- A2. check: hold ten jobs at a release signal on ten machines; inspect ten distinct worker identities and overlapping execution times. Queue job eleven, release one job and verify the waiting job takes only the freed slot.
- A3. check: take the pinned machine offline, then submit a separate task requiring a missing tool. Inspect both waiting reasons and verify no machine accepted either task.
- A4. check: compare the returned patch with the expected fixture edit; compare the Mac working tree and upstream revision before and after.
- A5. check: disconnect after acceptance, let the job finish, reconnect and fetch the result twice. Verify one execution. Repeat with cancellation during disconnection and inspect its status before and after acknowledgement.
- A6. check: submit a private fixture task with only an unpaired, revoked or project-ineligible machine available in turn. Verify each refusal happens before the brief or source leaves the coordinator.

## Steps

- [ ] S1 (A1, A6). Pair one worker, limit project access and return one remote Pi result through ordinary delegation.
- [ ] S2 (A2, A3). Add placement, slot accounting and visible waiting reasons; demonstrate ten-machine concurrency.
- [ ] S3 (A4). Deliver a pinned revision and return changes without touching the caller's checkout.
- [ ] S4 (A5). Persist worker receipts, reconcile disconnects and confirm cancellation across the connection.

## Open questions

- Must queued work start while the Mac sleeps? An accepted job can finish on its worker either way. A Mac coordinator is simpler but cannot dispatch the next job while asleep; an always-on coordinator in the Proxmox VM can. Proposed first release: keep dispatch on the Mac unless unattended queue progress is required.
