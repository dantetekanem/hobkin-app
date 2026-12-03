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

**First live milestone (A15):** on `hobkin-pool-102`, keep a private project preview responsive while two real Pi agents work and a third waits. Once one agent finishes, the queued agent starts exactly once. Stop the project while an agent is still working. Proof A15 gives the order and pass criteria. The VM’s safe capacity is unknown.

## What the user controls

| In Hobkin | What the choice means |
| --- | --- |
| **Settings → External compute** | Pair one or more machines. For each, set allowed projects and the maximum number of concurrent agents; see the effective limit, current use and which workloads it can actually run. “Paired”, “idle” and “ready to run this project” are different facts. |
| **⌘N → Auto** | Start with a prompt, not a workspace-source dropdown. After the first Send, the Fast agent can answer a simple question itself or hand the conversation to a suitable agent and compute pool. Opening the window or typing starts nothing. |
| **Use external compute** | Unchecked keeps work on this Mac. When checked, Auto may choose among the workers authorized for this run. A manual override can pin a machine, tier or workspace; remember it separately from permission. If a pinned worker is unready, show why and do not substitute another. |
| **Workspace** | For a named project, reuse its authorized workspace. For a new scratch task, create an empty workspace without copying Mac files. If two projects match, ask which project the user means. If the only source is on the Mac, ask before sending the displayed commit to the named worker. Manual source selection remains an override. For an external chat, show its worker workspace and disable the Mac folder picker; edits stay on the worker. |
| **Agents** | The chosen agent takes over the same chat; show a small external badge with the worker name on hover or focus. Launching a subagent or sending a Ludicrous packet remains a separate, scoped approval. |
| **Project → Run on machine** | Use the project's own commands without a Pi session or model login. Starting a persistent service requires its own approval. Show the workspace, command and machine. For a service, show which content it serves, its readiness, logs, private preview and Stop. |

## Decisions

- **Agent switch:** the Fast agent interprets the first submitted prompt using the known project and allowed workspace names. It recommends a tier for the task and a place to work: prefer an authorized workspace that already has the code and required tools; among equivalent destinations, prefer one with capacity now. The coordinator enforces the current pairing, permissions and limits before handing over the original prompt and its authorized context. The Fast agent does not also run the task. One agent owns the chat and its next reply. Reopening the window or retrying the handoff must not send the prompt twice.
- A machine is a destination; an **agent slot** is permission for one active agent job. Two slots on one VM allow two jobs to overlap there. An idle conversation keeps its history, not a slot. The effective limit must not exceed either the worker's configured maximum or the coordinator's limit. Increasing a number on the Mac alone does not create capacity. Show, for example, “0 of 2 agents running” rather than implying two machines are needed.
- A running project is a separate workload. It uses CPU, RAM, disk and possibly private ports, but is **not** an agent and does not hold an agent slot just to stay up. Admit both kinds of work against the machine's resource budget. Queue or refuse work that does not fit and say why; do not silently run it elsewhere, starve the project, or evict another guest. Pick the operational limit from measurements, not the vCPU count. Reducing a limit drains existing work rather than killing it.
- Each agent, build or service names its workspace and access mode. Readers can share a fixed snapshot. An editor or build that writes needs its own copy or exclusive access to the files it changes; otherwise refuse the write before it starts and show the conflict. Pin each service to the content it started with (revision plus a digest for additional inputs or built artifacts). Keep its writable state private to that run. Editing or building the same project must not replace what the preview serves; the user starts a new run to serve new content.
- A one-shot build or test ends with its exit status and bounded output. Give a service a run ID before Start. Show **starting** until the readiness probe passes, then **ready**. A readiness timeout or unexpected exit is **failed**, with the reason and logs. Stop targets that ID: show **stopping** until the worker confirms cleanup, then **stopped**. If contact is lost, show **unknown**, retain any pending Stop and keep the reservation. After reconnect or worker restart, reconcile the same ID. Release its reservation only after confirming its processes, preview port and route are gone, including after failure. Repeating Start or Stop for that run must not create another instance.
- Pairing permits a connection. Authorize source transfer, agents, one-shot project commands and persistent services separately for the named machine and workspace. Limit preview access to the authorized coordinator, workspace and service run. Stop or revocation closes that preview, including open connections; a URL alone grants no access. Subagents do not inherit permission from a remote chat. Ludicrous mode keeps its existing planning, ownership, checks and landing rules. Changing an agent limit is not permission to launch more agents.
- Use unprivileged, isolated project execution with declared dependencies. A disposable offline test is one useful mode, **not** the entire project environment. Projects needing dependencies, writable state or a private preview must have those needs shown before setup. Do not mount either home, forward model credentials, grant a general host shell, expose public ports or apply a returned patch by default. No silent host execution when isolation or tools are unavailable. No production deployments under a project-run permission.
- Assign durable IDs to work before dispatch. Contact lost means **unknown**. Keep the reservation until the actual outcome is known; reconcile or stop the same run on reconnect. Never start a replacement solely because a result was late. The Mac schedules while awake; an accepted service or job need not stop because the Mac disconnects.

## Out of scope

Pooling CPUs into one virtual machine, hosting a model, increasing provider quotas, production hosting, public ingress, changing Ludicrous mode's approval rules or provisioning a fleet. Private development services on the paired VM are **in** scope.

## Acceptance

- A1. Existing local delegation is unchanged; a real remote Pi result reaches the originating conversation.
- A2. With an effective limit of two, admit two agent jobs on one VM only if both fit alongside the other workloads. A third waits for capacity and starts once. Report whether the slot limit or the resource budget blocked admission.
- A3. Offline, busy, unsupported and disallowed are distinct states. Pinned work never silently falls back to a different destination.
- A4. A remote fixture change returns as a patch against its authorized commit; neither the Mac nor upstream is changed.
- A5. Loss of contact preserves the agent or service run ID and its reservation. Cancel or Stop stays pending until confirmed; reconnecting cannot launch a replacement.
- A6. No unauthorized machine receives a project's brief or source. An empty worker workspace does not grant access to Home. Unauthorized clients and unrelated workloads cannot open another run’s preview.
- A7. The window shows paired machines, operation readiness, queued and active agents, and running projects separately.
- A8. Settings manages multiple destinations, effective agent limits and independent per-project grants. Neither an agent grant nor permission to build or test authorizes a persistent service.
- A9. ⌘N can start a worker conversation and continue it in the same workspace and Pi session. The same write-conflict rules apply on later turns.
- A10. Ludicrous mode sends only explicitly authorized packets. Planning stays local; the conductor retains checks and landing.
- A11. Subagents need separate user approval for the displayed run or turn, worker and project. No remote chat may grant itself children.
- A12. Home can start a named empty workspace or reopen an authorized project on the worker without sending Mac files. Copying a committed Mac project is a separate choice.
- A13. A project can build and run tests on the VM. A one-shot check returns the actual exit code and bounded output; disposable runs leave workspace files alone.
- A14. A project runs on the VM without an active agent. The user can identify the content behind its private preview, inspect logs, revoke preview access and stop that instance. Startup failure, crash, unknown status and confirmed cleanup are distinguishable.
- A15. A project and two agents coexist on one VM within limits recorded before the trial. During their overlap the preview must serve the expected content within its response-time budget. Stopping the project preserves the workspace and leaves other work running.
- A16. As a separate fleet-scale check, ten eligible machines can take ten independent jobs and an eleventh can wait. This does not gate the single-VM milestone.
- A17. In Auto, the user can send a first prompt without choosing a source, tier or worker. The switch keeps the same conversation, honors explicit pins and cannot expand permissions.

## Proof

Use the normal window and an actual paired Linux worker for live claims. A configuration change, a capability advertisement or local test processes do not establish live execution.

- A1. check: compare the returned hostname and revision with independent reads on the VM; verify the conversation receives one result.
- A2. check: compare two distinct job IDs, overlapping worker execution times and the **same** worker ID. Queue a third; verify exactly one new start after a release. Separately, use a fixture with a free slot but insufficient memory budget; admission must wait or refuse and name memory as the reason.
- A3. check: inspect queue reasons for busy, unreachable and unsupported targets. Verify no substitute accepts the job.
- A4. check: compare returned patch bytes and base revision; verify the Mac fixture and upstream ref are unchanged.
- A5. check: on a fixture, lose contact during service Start and again during Stop; exercise worker restart and repeat the requests for the same ID. Verify one start, unknown status while unreachable, and no released reservation before confirmed cleanup. For agents, read the same result twice and check pending versus confirmed cancellation. Live interruption trials remain paused; any separately approved link test affects only its dedicated test connection, never the VM network.
- A6. check: refuse unpaired, revoked and project-ineligible machines before either brief or bundle leaves the Mac. For a ready service, open the preview through its authorized coordinator; deny the same address to an ungranted client and an unrelated workload. Revoke just preview access: the open connection closes and reopening fails while the service keeps running.
- A7. check: compare the live agent and project views with the worker during the combined milestone. Distinguish an idle but outdated worker from a busy compatible worker.
- A8. check: add a second destination without replacing the first. Edit one limit and grant, and verify the other is unchanged. When the worker-side limit is lower, display that effective limit. Try to start a service with only an agent grant, then with only a one-shot command grant. Both must refuse before launch.
- A9. check: create a file on turn one, read it on turn two, and verify the same remote session. Re-pairing must block rather than substitute.
- A10. check: follow one window-approved remote packet through landing only on its run branch; an unconfirmed stop stays pending.
- A11. check: run a granted child and refuse one without permission. Reopening a form may restore a worker choice but must not submit a job.
- A12. check: toggle the checkbox without dispatching. Start empty from Home, then reopen an existing allowed worker project. Verify its files survive without sending a bundle or scanning Home. Separately verify a granted Mac checkout arrives at the displayed revision.
- A13. check: exercise the sample project's own build and passing and failing tests in its worker workspace; compare exit codes, output and source before/after. A file-only grant cannot run them.
- A14. check: start the sample app without Pi. Match its private response to the run ID and content recorded at Start. Reopen the window and inspect the same run and logs. Exercise a readiness timeout and a crash after readiness in separate fixture runs; neither may remain ready. For failure and Stop, confirm that the owned processes, port, preview route and reservation have been released. A Stop request alone is not proof.
- A15. check: use one evidence record for the ordered trial below. Capture the worker ID, sample revision and served-content digest, workspace and run IDs, and timestamped worker events, preview responses and resource samples.
  1. **Set the limits first.** In a separately authorized preflight, record the sample workload, current guest allocations and baseline with neighboring guests running. Record approved numeric budgets for the VM, service and agent jobs. Specify minimum available memory on the VM and host, CPU, swap and disk-pressure limits, and a stop condition. Set the maximum preview response time, minimum two-agent overlap and sampling interval. Missing limits or missing samples cannot count as a pass.
  2. Start the sample service without Pi. Record readiness and a successful private response for that content. Keep probing the preview and sampling the VM and host through the overlap; a before-and-after pair is insufficient.
  3. Start two real agents on the same worker and confirm both are executing. Have one edit or build the **served project**: show that it uses an isolated copy or receives a visible conflict before changing shared files. Check the preview still returns the original content.
  4. While both agents are executing, submit a third. Record its queue reason and zero worker starts. Show successful preview probes **during** the required overlap. Finish one agent; observe exactly one start for the queued job, after the release, on the same worker.
  5. Stop the service **while another agent is executing**. Confirm the preview closes and rejects a new request, the service’s processes and reservation are gone, and workspace files remain intact. Record further progress from that same agent after Stop. A breached limit, a failed probe while the preview should be ready, or an out-of-memory kill fails the trial even if all jobs finish. Report the measured constraint; do not raise the limit to obtain a pass.
- A16. check: use ten distinct, explicitly available machines and observe overlapping execution. This check grants no authority to create or rent machines.
- A17. check: from ⌘N, ask a simple question (no worker dispatch), then in a fresh chat ask to test a named project already authorized on a capable worker. Without using a source picker, observe one handoff, one execution, and a follow-up in the same chat and workspace. Record Send-to-first-reply time against the same launch with a manual pin so the cost of routing is visible. With external compute off or the grant revoked before handoff, no brief or source reaches the worker. An ambiguous project prompts for its name before dispatch.

## Steps

Existing work is the starting point. `notes.md` holds revisions, job IDs, test evidence and rollout details; it describes the implementation, not a commitment to its current limits.

- [ ] S1 (A1, A6). Keep ordinary delegation and grant enforcement. A1 is verified live (`job-e65e2aed4559`); negative grant cases have local evidence.
- [ ] S2 (A2, A3). Expose and enforce effective per-machine agent limits. Prove two concurrent jobs and one queued **on the same VM**. A single-machine multi-agent run is not yet proven.
- [x] S3 (A4). A real worker returned the requested patch without applying it (`job-7485dec836e7`).
- [ ] S4 (A5). Agent recovery was demonstrated on a simulated link. Service recovery still needs proof. Live interruption trials remain paused; no guest or network outage is authorized.
- [ ] S5 (A7). The live host served inventory. Observe the native window during concurrent agent and project work, not just an idle or fixture view.
- [ ] S6 (A8). Two-destination management passed locally. Verify the effective concurrency control independently of pairing and readiness.
- [ ] S7 (A9). Verify two window-approved chat turns on the real worker; local protected-profile checks passed.
- [ ] S8 (A10). Verify an authorized Ludicrous packet on the real worker; local landing checks passed.
- [ ] S9 (A11). Verify scoped subagent authorization on the real worker; local child-grant checks passed.
- [ ] S10 (A12, A13). Named folders, explicit source selection and bounded test receipts have local evidence. Reopening a registered project independently of its chat still needs proof. The Linux testing environment has not been installed or verified on VM 102.
- [ ] S11 (A14). Deliver a project run independent of Pi: project commands, managed lifetime, private preview, logs, readiness and confirmed Stop. No live proof yet.
- [ ] S12 (A15). Run the combined milestone on the dedicated VM and measure it before proposing a higher day-to-day limit.
- [ ] S13 (A16). Retain the fleet proof as conditional work; do not block S2 or S11 on nine more machines.
- [ ] S14 (A17). ⌘N Auto is implemented. Mounted form and local worker checks cover a direct Fast answer, the project handoff and the next turn in the same chat. Verify with the real window, model and Linux worker before adopting it elsewhere. Subagent and Ludicrous mode approvals are unchanged.

## Rollout boundary

`hobkin-pool-102` is currently paired, configured for one agent, and last reported worker version `0.4.1` without the newer chat roles. Its recorded allocation is 2.5 GiB RAM and two low-priority vCPUs capped at one core. The one-agent limit was a setup choice, not a product ceiling. This scope change does not change that setting, install software, start a service, resize a guest or reopen the paused recovery trial. Verify the capability, operating limits and way back before any separately authorized live rollout.
