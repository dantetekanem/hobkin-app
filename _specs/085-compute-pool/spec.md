---
{
  "id": "085-compute-pool",
  "title": "External compute: agents and project environments",
  "kind": "work",
  "status": "doing",
  "depends": [],
  "updated": "2026-12-03"
}
---
# External compute: agents and project environments

## Outcome

Use a paired Linux VM as a development machine from Hobkin. On **one VM**, the user can run multiple agents concurrently and start, inspect, test and stop a project. A running project belongs to its workspace, not to the chat that happened to start it. The Mac is the control window; no second VM is needed to deliver this outcome.

**First live milestone:** open an approved sample project on `hobkin-pool-102`, start it and open its private preview from the Mac. While it serves requests, run two real Pi jobs on that same VM. With the agent limit set to two, a third waits. Finish one job: the third starts once and the project stays up. Stop the project from Hobkin and verify its process and preview are gone without stopping another job. Record the worker, revision, run IDs, overlapping times and actual resource usage. This is the acceptance target, not a claim about what the current VM can safely handle.

## What the user controls

| In Hobkin | What the choice means |
| --- | --- |
| **Settings → External compute** | Pair one or more machines. For each, set allowed projects and the maximum number of concurrent agents; see the effective limit, current use and which workloads it can actually run. “Paired”, “idle” and “ready to run this project” are different facts. |
| **⌘N → Use external compute** | Unchecked means local. Checking reveals external destinations; show the last pairing or the sole paired machine, not **This Mac** as the selected external worker. Show an outdated worker by name with the reason Start is unavailable. Opening or selecting never dispatches. |
| **Workspace** | From Home, name an empty worker folder, reopen an authorized project already on the worker, or explicitly copy a granted Mac project at a displayed commit. Only the last option transfers source. Disable the Mac folder picker for an external chat. Show the chosen worker workspace; edits persist there, not in the Mac checkout. |
| **Agents** | A chat, delegated task, authorized subagent or Ludicrous packet can target the machine. The launch action names the destination and scope of approval. Remember the last choice per project without treating it as fresh permission. |
| **Project → Run on machine** | From the project or workspace, use its own setup, build, test or start command. No Pi session or model login is required to run the project's command. Reuse the workspace across runs. Show the workspace, command, machine and, for a service, readiness, logs, private preview and Stop. |

## Decisions

- A machine is a destination; an **agent slot** is permission for one active agent job. Two slots on one VM allow two jobs to overlap there. An idle conversation keeps its history, not a slot. The effective limit must not exceed either the worker's configured maximum or the coordinator's limit. Increasing a number on the Mac alone does not create capacity. Show, for example, “0 of 2 agents running” rather than implying two machines are needed.
- A running project is a separate workload. It uses CPU, RAM, disk and possibly private ports, but is **not** an agent and does not hold an agent slot just to stay up. Admit both kinds of work against the machine's resource budget. Queue or refuse work that does not fit and say why; do not silently run it elsewhere, starve the project, or evict another guest. Pick the operational limit from measurements, not the vCPU count. Reducing a limit drains existing work rather than killing it.
- A one-shot build or test ends with its exit status and bounded output. A service can stay up after an agent finishes; a successful launch needs a readiness check, not just a PID. Stop addresses that exact run, cleans up its processes and private ports, and leaves the workspace and other workloads intact. Closing and reopening the Mac window must not duplicate a service or agent.
- Pairing permits a connection, not all projects or every kind of work. Authorize file transfer, external agents and project execution for the named machine and workspace. Subagents do not inherit permission from a remote chat. Ludicrous mode keeps its existing planning, ownership, checks and landing rules. Changing an agent limit is not permission to launch more agents.
- Use unprivileged, isolated project execution with declared dependencies. A disposable offline test is one useful mode, **not** the entire project environment. Projects needing dependencies, writable state or a private preview must have those needs shown before setup. Do not mount either home, forward model credentials, grant a general host shell, expose public ports or apply a returned patch by default. No silent host execution when isolation or tools are unavailable. No production deployments under a project-run permission.
- Assign durable IDs to work before dispatch. Contact lost means **unknown**. Keep the reservation until the actual outcome is known; reconcile or stop the same run on reconnect. Never start a replacement solely because a result was late. The Mac schedules while awake; an accepted service or job need not stop because the Mac disconnects.

## Out of scope

Pooling CPUs into one virtual machine, hosting a model, increasing provider quotas, production hosting, public ingress, changing Ludicrous mode's approval rules or provisioning a fleet. Private development services on the paired VM are **in** scope.

## Acceptance

- A1. Existing local delegation is unchanged; a real remote Pi result reaches the originating conversation.
- A2. Two agent jobs overlap on one VM with an effective limit of two; a third waits and starts once when a slot is released.
- A3. Offline, busy, unsupported and disallowed are distinct states. Pinned work never silently falls back to a different destination.
- A4. A remote fixture change returns as a patch against its authorized commit; neither the Mac nor upstream is changed.
- A5. Loss of contact preserves the original job and reservation. Cancel stays pending until confirmed.
- A6. No unauthorized machine receives a project's brief or source. An empty worker workspace does not grant access to Home.
- A7. The window shows paired machines, operation readiness, queued and active agents, and running projects separately.
- A8. Settings manages multiple destinations, effective agent limits and independent per-project grants.
- A9. ⌘N can start a worker conversation and continue it in the same workspace and Pi session.
- A10. Ludicrous mode sends only explicitly authorized packets. Planning stays local; the conductor retains checks and landing.
- A11. Subagents need separate user approval for the displayed run or turn, worker and project. No remote chat may grant itself children.
- A12. Home can start a named empty workspace or reopen an authorized project on the worker without sending Mac files. Copying a committed Mac project is a separate choice.
- A13. A project can build and run tests on the VM. A one-shot check returns the actual exit code and bounded output; disposable runs leave workspace files alone.
- A14. A project can run as an application on the VM without an active agent. The user can open its private preview, inspect logs and stop that instance from Hobkin.
- A15. On the same VM, a running project and two active agents coexist within measured limits. Stopping one does not stop the others.
- A16. As a separate fleet-scale check, ten eligible machines can take ten independent jobs and an eleventh can wait. This does not gate the single-VM milestone.

## Proof

Use the normal window and an actual paired Linux worker for live claims. A configuration change, a capability advertisement or local test processes do not establish live execution.

- A1. check: compare the returned hostname and revision with independent reads on the VM; verify the conversation receives one result.
- A2. check: compare two distinct job IDs, overlapping worker execution times and the **same** worker ID. Queue a third; verify exactly one new start after a release.
- A3. check: inspect queue reasons for busy, unreachable and unsupported targets. Verify no substitute accepts the job.
- A4. check: compare returned patch bytes and base revision; verify the Mac fixture and upstream ref are unchanged.
- A5. check: once separately authorized, interrupt only the dedicated test connection after acceptance. Read the same result twice, then check pending versus confirmed cancellation. Do not interrupt the VM's network.
- A6. check: refuse unpaired, revoked and project-ineligible machines before either brief or bundle leaves the Mac.
- A7. check: compare the live agent and project views with the worker during the combined milestone. Distinguish an idle but outdated worker from a busy compatible worker.
- A8. check: add a second destination without replacing the first. Edit one limit and grant, and verify the other is unchanged. When the worker-side limit is lower, display that effective limit.
- A9. check: create a file on turn one, read it on turn two, and verify the same remote session. Re-pairing must block rather than substitute.
- A10. check: follow one window-approved remote packet through landing only on its run branch; an unconfirmed stop stays pending.
- A11. check: run a granted child and refuse one without permission. Reopening a form may restore a worker choice but must not submit a job.
- A12. check: toggle the checkbox without dispatching. Start empty from Home, then reopen an existing allowed worker project. Verify its files survive without sending a bundle or scanning Home. Separately verify a granted Mac checkout arrives at the displayed revision.
- A13. check: exercise the sample project's own build and passing and failing tests in its worker workspace; compare exit codes, output and source before/after. A file-only grant cannot run them.
- A14. check: start the sample app without Pi, verify a private response identifying the revision, reopen the window, inspect logs, then Stop. Confirm its process and preview close, not just that a stop request was sent.
- A15. check: perform the first live milestone above. Record guest/host headroom, responsiveness and any OOM kills. If the approved resources cannot sustain it, report the measured limit rather than a pass.
- A16. check: use ten distinct, explicitly available machines and observe overlapping execution. This check grants no authority to create or rent machines.

## Steps

Existing work is the starting point. `notes.md` holds revisions, job IDs, test evidence and rollout details; it describes the implementation, not a commitment to its current limits.

- [ ] S1 (A1, A6). Keep ordinary delegation and grant enforcement. A1 is verified live (`job-e65e2aed4559`); negative grant cases have local evidence.
- [ ] S2 (A2, A3). Expose and enforce effective per-machine agent limits. Prove two concurrent jobs and one queued **on the same VM**. A single-machine multi-agent run is not yet proven.
- [x] S3 (A4). A real worker returned the requested patch without applying it (`job-7485dec836e7`).
- [ ] S4 (A5). Recovery was demonstrated on a simulated link. Live interruption trials remain paused; no guest or network outage is authorized.
- [ ] S5 (A7). The live host served inventory. Observe the native window during concurrent agent and project work, not just an idle or fixture view.
- [ ] S6 (A8). Two-destination management passed locally. Verify the effective concurrency control independently of pairing and readiness.
- [ ] S7 (A9). Verify two window-approved chat turns on the real worker; local protected-profile checks passed.
- [ ] S8 (A10). Verify an authorized Ludicrous packet on the real worker; local landing checks passed.
- [ ] S9 (A11). Verify scoped subagent authorization on the real worker; local child-grant checks passed.
- [ ] S10 (A12, A13). Named folders, explicit source selection and bounded test receipts have local evidence. Reopening a registered project independently of its chat still needs proof. The Linux testing environment has not been installed or verified on VM 102.
- [ ] S11 (A14). Deliver a project run independent of Pi: project commands, managed lifetime, private preview, logs, readiness and confirmed Stop. No live proof yet.
- [ ] S12 (A15). Run the combined milestone on the dedicated VM and measure it before proposing a higher day-to-day limit.
- [ ] S13 (A16). Retain the fleet proof as conditional work; do not block S2 or S11 on nine more machines.

## Rollout boundary

`hobkin-pool-102` is currently paired, configured for one agent, and last reported worker version `0.4.1` without the newer chat roles. Its recorded allocation is 2.5 GiB RAM and two low-priority vCPUs capped at one core. The one-agent limit was a setup choice, not a product ceiling. This scope change does not change that setting, install software, start a service, resize a guest or reopen the paused recovery trial. Verify the capability, operating limits and way back before any separately authorized live rollout.
