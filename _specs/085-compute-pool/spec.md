---
{
  "id": "085-compute-pool",
  "title": "Compute pool",
  "kind": "work",
  "status": "doing",
  "depends": [],
  "updated": "2026-12-03"
}
---
# Compute pool

## Outcome

From Hobkin on a Mac, the user can delegate work to other computers they own and get the results back in the conversation or work item that asked for them. One Linux VM on Proxmox is enough to start. With ten eligible computers offering one slot each, ten independent tasks can run at the same time, one per computer. Ordinary delegation, a chat started with ⌘N, and authorized workers in Ludicrous mode use the same pool. The Mac remains the coordinator.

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
- A7. In ⌘N the user can see the new agent’s selected destination (This Mac by default) and which paired machines are available. The Agents sidebar shows active pool jobs and where they are running or waiting. Opening either view never dispatches work. The conversation destination sits beside Folder in ⌘N. Seeing the paired machines does not require a folder choice; sending a project to one does.
- A8. Settings → External compute lets the user pair more than one named SSH destination without replacing another. Project grants are explicit and independent for each machine.
- A9. Choosing a worker in ⌘N starts the conversation on that worker, including later turns in the same workspace. The launch action names the destination. Choosing This Mac keeps the existing local path.
- A10. Ludicrous mode can use an explicitly selected worker for build packets. Planning, packet ownership, checks and landing remain under the conductor’s control. Stop cannot claim a remote packet stopped before confirmation.
- A11. External subagents need a separate, visible authorization for this run, worker and project. An ordinary local Pi parent can receive it for its first turn. A remote chat cannot grant its own children permission. In each launch form, remember its last choice for that project, but do not treat opening a form or a stored preference as permission to send anything. A missing, replaced, unsupported or disallowed worker is not permission to use a different one.

- A12. ⌘N starts with an unchecked **Use external compute** checkbox beside Folder. Checking it shows the available destinations but creates nothing. While checked, Start requires a selected external destination for the chat or its helpers. Unchecking it restores local launch. From Home, the user can name an empty folder on the chosen worker instead of choosing a Mac checkout. Starting there sends no Mac files. Bringing an existing project is a distinct choice and still requires its grant.
- A13. The user can authorize builds and tests in an external workspace. Commands get a disposable, offline copy of its current files, not the worker’s login, the Mac, or either machine’s home. The conversation receives the exit status and bounded output. An unavailable test environment must not fall back to running commands directly on the worker or Mac.

## Proof

- A1. check: delegate locally, then pair a Linux VM with one slot and ask Pi there to report the hostname and project revision. Compare both to the VM and inspect the result on the Mac.
- A2. check: hold ten jobs at a release signal on ten machines; inspect ten distinct worker identities and overlapping execution times. Queue job eleven, release one job and verify the waiting job takes only the freed slot.
- A3. check: take the pinned machine offline, then submit a separate task requiring a missing tool. Inspect both waiting reasons and verify no machine accepted either task.
- A4. check: compare the returned patch with the expected fixture edit; compare the Mac working tree and upstream revision before and after.
- A5. check: disconnect after acceptance, let the job finish, reconnect and fetch the result twice. Verify one execution. Repeat with cancellation during disconnection and inspect its status before and after acknowledgement.
- A6. check: submit a private fixture task with only an unpaired, revoked or project-ineligible machine available in turn. Verify each refusal happens before the brief or source leaves the coordinator.
- A7. check: open ⌘N with the project's worker paired and compare its free slots with the pool. Follow a job from queued to assigned to finished in the sidebar; it must not claim to be running before assignment or remain active after completion.
- A8. check: pair two different workers in Settings, reopen the list, grant a project to only one, then remove it. The other worker and its permissions must stay unchanged. The pairing code must not reach integration hooks, workflows or logs.

- A9–A11. Check two turns on the selected worker, including a change in the first turn visible in the second. Submit only from the window; an unsupported host, expired permission or different pairing must refuse before a brief, source or local fallback is launched. Check a Ludicrous packet through landing in its run branch only. Exercise child delegation both with and without permission. Reopen each form and check the last choice is shown without sending a job; change the project or replace the worker and check the previous authorization does not travel.

- A12–A13. From Home, open and dismiss the control: no launch or folder is created. Start a named empty workspace; verify no checkout or bundle left the Mac. In a separate authorized project workspace, run a passing and a failing test against a worker edit. Check the reported results, that the test’s generated files stay in its disposable copy, and that a chat without testing permission cannot run code. Repeat on the paired Linux worker before calling testing live.

## Steps

- [ ] S1 (A1, A6). Pair one worker, limit project access and return one remote Pi result through ordinary delegation. Built 2026-12-02 in 73e686bfd, 324b5769c, 21a0c86f1 and 766a2d352: `hobkin worker` (init, show, op, run), `hobkin pool` (pair, allow, deny, slots, revoke, remove, refresh, jobs, job, cancel, tick) and `hobkin session --machine`. Seen on this Mac with real worker processes over the local link and a stub agent in place of Pi: with no machine paired a session stays local; a paired worker's report, naming its host and the exact revision, reached the conversation (A1); an unpaired, revoked, project-ineligible or swapped worker got neither brief nor source (A6). Also driven once through the `hobkin` command in a scratch home. Live checkpoint: one dedicated Debian VM was paired over host-key-verified SSH, granted this project only, and reported one free slot. A1 passed on that VM with real Pi: the live Mac host dispatched `job-e65e2aed4559`, and the originating conversation received the worker's hostname and exact revision once. Both matched a separate SSH check. The A6 refusal cases above were tested locally; the live pairing and project grant were checked on the VM.
- [ ] S2 (A2, A3). Add placement, slot accounting and visible waiting reasons; demonstrate ten-machine concurrency. Built in 561beaaeb and 21a0c86f1. Seen with ten local worker processes: ten jobs ran at once on ten distinct workers, and an eleventh took only the slot that freed (A2); a job pinned to an offline machine waited, one needing a tool no machine has said so, and no machine accepted either (A3). Left: A2 on ten real machines.
- [x] S3 (A4). Deliver a pinned revision and return changes without touching the caller's checkout. Built in b117336a5, 324b5769c and 21a0c86f1. Seen: the patch came back against R and applies to a clone of the upstream; the Mac checkout's status, HEAD, refs and config, and the upstream, stayed as they were, and an uncommitted file stayed on the Mac. Live A4 also passed: on the paired Linux VM, ordinary job `job-7485dec836e7` edited the requested fixture at the exact commit. The returned patch matched the worker's diff byte for byte. The Mac fixture, checkout HEAD during the job and GitHub main did not change.
- [x] S4 (A5). Persist worker receipts, reconcile disconnects and confirm cancellation across the connection. Built in 324b5769c and 21a0c86f1. Seen with a link that drops on cue: a lost reply to an accept was asked about before anything was sent again, and the job was found running there; after reconnecting, its one execution and one result came back under its id, and the worker gave the same result twice; a cancel sent while the machine was unreachable stayed pending until the worker confirmed the stop. Not yet run with a real network drop.

- [ ] S5 (A7). Show delegation capacity in ⌘N and active jobs in the Agents sidebar without changing Start or dispatch. The live window used the read command on 2026-12-02; project capacity and the dock transitions were checked separately. Left: observe an active job in the native window.
- [ ] S6 (A8). Manage independent destinations and their project grants in Settings. The mounted form passed the two-destination check using the real coordinator registry with simulated SSH peers. The candidate read this Mac’s one paired worker without contacting it. Still to observe: Manage workers reading the list in the running native window; no second live destination was paired.

- [ ] S7 (A9). ⌘N routes to the selected machine. The window command, coordinator and detached test worker completed two turns in one Pi session; a worker edit survived reopening the coordinator and the Mac checkout stayed unchanged. Left: two turns in the native window on the Proxmox worker.
- [ ] S8 (A10). An approved Ludicrous packet ran on a local test worker and landed once on its run branch. Stop kept unconfirmed packets pending. Ordinary delegation still returns patches without applying them. Left: a window-approved run on the actual worker.
- [ ] S9 (A11). The forms remember their last successful choices by project without granting access on open. A local test parent used one authorized external child, joined its report and lost the grant before turn two. Left: observe an explicitly authorized child on Proxmox.

- [ ] S10 (A12, A13). The mounted ⌘N form and local workers exercised named empty and project folders. Test results include the command's own exit and output, separate from the model's wording. A runner fixture exercised the disposable copy, timeout and output limits; the native Linux test was skipped. Left: enable the test environment with permission and verify passing and failing commands on Proxmox.

## Open questions

- Must queued work start while the Mac sleeps? An accepted job can finish on its worker either way. A Mac coordinator is simpler but cannot dispatch the next job while asleep; an always-on coordinator in the Proxmox VM can. Proposed first release: keep dispatch on the Mac unless unattended queue progress is required.
