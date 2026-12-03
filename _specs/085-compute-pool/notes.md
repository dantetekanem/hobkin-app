# Compute pool: working notes

The spec defines the target: one machine can run multiple agents **and** a project independently of a chat. This file records what was built and measured, beginning with S1–S4 on 2026-12-02.

### Scope correction, 2026-12-03

VM 102’s one-slot setting was a conservative bring-up limit, not a benchmark. The Mac currently reports configured slots minus active reservations (`pool/machines.mjs`, `machineView`); the worker enforces its own limit on acceptance. Neither figure measures spare CPU or RAM. The revised A2 tests two agents on **one** worker; the former ten-machine test is A16. No limit was changed for this rescope.

A13’s offline test runner is not A14’s project runtime. It terminates a command and discards its copy. A14 needs a separately owned project process with readiness, private preview, logs and confirmed stop. A15 requires seeing it serve the project while two real agent jobs overlap. None of A2, A14 or A15 is proven on the VM. The next proof should use an approved sample project and the existing machine, not additional VMs.

## Shape

- **The coordinator is the Mac's hobkin.** It keeps the paired machines and the jobs under `runtime/pool/` in its home, places and dispatches jobs, and reconciles them. The running host drives it on its tick; `hobkin pool tick` drives it by hand. A lock on `runtime/pool` keeps two drivers from placing the same job twice.
- **The worker is `hobkin worker` on the other machine**, run by an unprivileged user (it refuses uid 0), with its own home (`~/.hobkin-worker` by default, never a hobkin home). Each request is one short process, `hobkin worker op`, reading one request on stdin and printing one reply. A job runs in a detached runner process (`hobkin worker run <job>`), so it carries on whatever happens to the connection that started it.
- **SSH is the link.** The coordinator runs `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes <destination> hobkin worker op` per request. No listener is opened anywhere, the user's own SSH keys authenticate the connection and SSH encrypts it. Tests and local fixtures use a local link instead: the same op run as a local process with `--home <worker home>`. Nothing else differs, so the local link exercises everything but SSH itself.
- **Pairing is explicit and two-sided.** `hobkin worker init` on the machine prints a one-time pairing code. `hobkin pool pair <name> --ssh <dest> --code <code>` on the Mac sends that code with a fresh token; the worker keeps only the token's hash and the coordinator's id, and answers to nobody else. Every later request carries the token, and every reply carries the worker's id, which the coordinator compares with the id it paired: a different machine behind the same address gets nothing.
- **Projects are allowed one by one.** A project is the real path of the checkout's top folder (or of the folder, outside git). `hobkin pool allow <machine> <path>` grants one. Pairing grants none.
- **The worker's execution record lives in Pi Durable** (`worker.sqlite` in the worker home, one document of job records), opened under the worker home's lock for each short read or commit. The Mac's hobkin database never leaves the Mac.

## Protocol (v1)

`src/cli/pool/protocol.mjs` is the contract. A request is one JSON line, then, for `accept` with source, exactly `source.bytes` raw bytes (a git bundle). A reply is one line, `HOBKIN-WORKER-REPLY <json>`, so anything a login script prints is ignored.

| op | needs token | does |
| --- | --- | --- |
| `hello` | no | the worker's public identity: id, name, hostname, user, platform, tools, slots, whether this coordinator is its paired one. Never job data. |
| `pair` | code | binds the worker to this coordinator's id and token hash; refused with a wrong or used code, or when another coordinator holds it. |
| `unpair` | yes | forgets the coordinator: every later request from it is refused. |
| `accept` | yes | takes a job by its id. The same id again returns the same receipt (`duplicate: true`) and never a second execution. Refused when its slots are full or it lacks a needed tool. |
| `status` | yes | the job's record: state, times, executions, cancel. |
| `result` | yes | an ended job's result: outcome, final text, patch against the input revision. The same every time. |
| `cancel` | yes | asks the runner to stop. Confirmed only by the record: `cancelled` with `stoppedAt`, or the job had already ended. |
| `list` | yes | every job's id, state and times. |

Worker job states: `accepted → running → finished | failed | cancelled | interrupted`. `interrupted` means the runner died without an end (the worker restarted), or `cancelled` when a cancel had been asked for; either is reported, never run again. A coordinator sees only the jobs it sent.

## Jobs on the Mac

A job is `runtime/pool/jobs/<job-id>.json`, written by rename. Its id is assigned before anything is sent. States: `queued → sending → accepted → running → finished | failed | cancelled | refused | interrupted`. Once it ended and the caller was told, it moves to `jobs/done/`, so the tick, which the host runs every second, reads only the jobs under way.

Beside the jobs, `runtime/pool` holds `coordinator.json` (this hobkin's id, made once), `machines.json` (what the user decided per machine: link, paired worker id, token, slots, projects, revoked; managed by the user in Settings or with `hobkin pool`, 0600, tokens never printed), `contact.json` (what each machine last said and whether it answered; written only by the tick) and `cancel/<job-id>.json` (a cancel asked for and not yet taken by the tick). So the user's change and the tick's never overwrite each other, and only the tick, under the pool's lock, rewrites a job that was sent.

- **The tick's order** (`coordinator.mjs`): take the cancels asked for; ask each machine that holds a job, or that a queued job may go to, who it is (`hello`) and how each of its jobs is; place the queued jobs; send them; tell the caller of each job that ended. The host asks a machine again at most every 15 s; `hobkin pool tick` asks every time. A failure on one machine is kept in the turn's answer and never stops the others.
- **Identity before anything leaves**: a machine said who it is in the same turn before a job goes to it, and every reply's worker id is compared with the one paired. A different worker at the same address, or one that was reset, makes the machine unreachable with that reason, and its jobs wait. Right before a send the user's settings are read again, so a machine revoked or a project taken back since placement gets nothing.
- **Turned away**: a worker that refuses a job (no free slot, a tool it lacks) keeps nothing; the job waits one poll and is placed again, with the worker's words as its reason.
- **Placement** is a pure function of the job, the machines and the jobs (`placement.mjs`). A pinned job only ever goes to its machine and waits for it while it is offline, busy or missing a tool. An unpinned job goes to the least busy eligible machine with a free slot, or waits with the reason. A job is refused outright, before anything is sent, when its machine is not paired or was revoked, or when no machine it may use is allowed its project. Placement never changes the destination or the tools the job asked for.
- **Slots**: a job holds its machine's slot from `sending` until it ends, including while contact is lost, since it may still be running there.
- **Lost contact** makes the outcome unknown, not failed: the job keeps its machine and its slot, shows `contact.lost`, and on reconnect the coordinator asks for that job id before anything else. A job lost during `sending` is asked about first and sent again only to the same machine, under the same id, which the worker deduplicates.
- **Cancel** sets `cancel.state = pending` and stays pending, connected or not, until the worker's record shows the stop (`confirmed`) or an end that came first (`too-late`).
- **Source**: with `--revision`, the coordinator fetches that one commit, depth 1, from the checkout into a temporary repository and bundles it (about 10 MB for hobkin-app). The checkout, its refs and its config are only read. The worker marks the commit shallow, fetches the bundle and checks it out detached, so its `HEAD` is the same commit. Uncommitted files never travel; the CLI says so when there are any.
- **Patch**: after the agent ends, the worker stages everything in its workspace and returns `git diff --cached --binary <revision>`. The coordinator saves it as `jobs/<job-id>.patch`, records the revision it sent as the base, and names the file in the report. Nothing applies it.
- **What travels**: the brief, the tools it needs, the revision and its source, the model the tier names. Never the user's directions, memories, learned lessons, credentials, integrations or home: a pooled session's brief is saved without the lessons a local one gets. The worker runs the agent with its own login.

## Ordinary delegation

`hobkin session --tier <tier> --machine <name|any> [--needs tool,…] [--revision <rev>]` saves the brief as today, records the session's start as today, and creates a pool job instead of a session request (an older host never sees it, so it cannot run it locally by mistake). The brief sent to the worker ends with "your last reply is your report". When the job ends, its report is written where the session's report goes and the session's end is recorded, so the conversation that started it hears of it exactly as of a local session. With no machine named, nothing changes.

## Seeing delegation in the window

Press **⌘N**, type the task and press **Send**. Auto uses the configured Fast Pi tier to read that first message and the registered project names, without file or command tools. A direct answer becomes turn one; for project work the chosen agent receives the original words and owns the same chat. Opening or typing sends nothing. Leave **Use external compute** unchecked to keep execution on the Mac. Checking it permits placement on an eligible, still-authorized worker, not a source transfer or build. If the project is ambiguous, the window asks which one. If a commit must be copied or a build needs permission, it names the commit or action and the worker before starting.

Choose **Manual** to pin the model, folder or worker instead. Next to **Folder**, **Use external compute** opens the worker choices; the closed form does not query inventory. Selecting a worker disables the Mac folder picker. Give its private folder a name and start empty, even from Home, or explicitly select a granted project’s committed files. The Start button names the destination. Opening the controls creates nothing. A remote chat has a small **External** badge; hover or focus it for the machine name.

**Allow builds and tests** is a separate permission and resets for the next launch. A worker without a verified test environment offers only file tools. For a local project chat, the separate subagent control can authorize an external file-only helper for its first turn. Remote chats cannot grant their own children permission. Existing local Pi and Claude Code launches keep their own tools.

In Ludicrous mode, choose **Packet workers run on** for the project. Planning and the conductor stay on the Mac. Only **Go Ludicrous** on the reviewed plan authorizes that pairing for its run. The window remembers its last successful choices separately for each home, project and launch form. A remembered worker that was removed, re-paired, revoked or became unsupported blocks submission rather than switching to This Mac.

**Delegated agents** below the chat lists active pool jobs; a pin is a requested machine, not an assignment. Finished jobs leave the list. Ordinary delegation still returns a report and an unapplied patch; a worker conversation receives its own replies in its original window.

In **Settings → External compute → Manage workers**, **Pair another machine** adds a prepared SSH worker under its own name. Pairing grants no projects: use **Grant access** on that worker to allow a checkout. Removing an unreachable worker forgets the Mac entry but does not confirm the worker unpaired.

The mounted Settings test calls the real host commands and reads the coordinator’s registry in a temporary home. With two simulated SSH peers, it added a second worker without replacing the first, granted only the second a project, and kept its grant when the first was removed. Opening the tile sent no command. The candidate also read the real registry: one worker, `hobkin-pool-102`, with the `hobkin-app` grant. No live pairing or permission was changed.

The ⌘N inventory and the Agents sidebar use the read-only `pool.overview` command. It reads the Mac coordinator, not SSH. A window connected to a host from before this command explains the missing support rather than reporting zero workers. The candidate read the real `hobkin-app` grant and rendered `hobkin-pool-102` with one of one slot free. The live window's host later served `pool.overview` successfully at 2026-12-03 02:22:51 UTC. The queued → running → finished dock transition was rendered with test data, not an additional live job.

## Running it on a real machine

Live checkpoint, 2026-12-02: Proxmox VM 102, `hobkin-pool-102`, runs Debian 13. The Mac pinned its SSH host key through the authenticated Proxmox guest agent before connecting as `hobkin` (uid 1000, no sudo). `hobkin pool refresh hobkin-pool-102` confirmed Linux x64 and one slot. Pairing granted zero projects; `pool allow` granted only `hobkin-app`. The nine worker source and manifest files matched commit `d2dbdc59a1dce11eb977cb7f9e864f7d304f9b41`. Bun 1.4.5 installed the frozen lockfile; Pi reports 1.6.0. No model credentials were transferred.

The VM has 2.5 GiB RAM, 4 GiB guest swap, 32 GiB thin disk and two low-priority vCPUs capped at one core in total. On 2026-12-02, 2 GiB moved from Home Assistant (6 to 4 GiB) to the idle worker (512 MiB to 2.5 GiB). Home Assistant's API and all eight previously running add-ons came back. Docker stayed up at 4 GiB. After the worker restarted, strict SSH and `pool refresh` confirmed the same worker ID, project grant and free slot. No job was in flight, so this does not prove A5.

After worker-local sign-in, `pi auth check` returned `ready`. The main conversation sent `job-e65e2aed4559` to `hobkin-pool-102`; the live host dispatched it without a manual tick. Real Pi returned the hostname and `fbdc57d44951fb93800ed45839c064f5efe397ec`. A separate SSH read of `hostname` and the job workspace's `git rev-parse HEAD` matched both. The worker reported one execution, no patch; the Mac recorded one start, one end and one posted notice.

At 19:48 EST, ordinary job `job-7485dec836e7` ran once on the VM over the original SSH connection. At the same detached revision as A1 it appended exactly `hobkin pool 085 plain patch proof` to `packages/hobkin/test/fixtures/tlc/sany-ok.out`. The saved 483-byte patch matched the worker's diff (SHA-256 `1d87c6edc56a34219855fe206840ccde73bcdbf0665f5b7e32c670b44c1df3dc`). The Mac ran `git apply --check` only. Its fixture stayed at the original blob `977bb23e673cad788d97507f9ab5ded3e5ba45e9`, its HEAD was `4816bae1` at both acceptance and delivery, and GitHub main stayed at `7a77dad1`. One report reached the originating conversation.

A4 did not exercise A5: no connection was cut and no cancellation job was sent. Before the plain edit, the Mac SSH config matched its pre-test digest and strict SSH worked. Ten-machine concurrency also remains unproved: there is one eligible machine.

For another explicitly authorized machine, the general setup is:

1. On the VM, as an unprivileged user (here `hobkin`), with git, Bun 1.4.5 and Pi installed and Pi signed in to the user's own model account: check out hobkin-app at the Mac's revision, run `bun install --frozen-lockfile` in `packages/hobkin`, then `hobkin worker init --name proxmox-1 --slots 1`. It prints the worker id and a pairing code. If `hobkin` or `pi` is not on the PATH a non-interactive SSH login gets, use absolute paths: `--agent '["/home/hobkin/.bun/bin/pi","--print","--mode","text","--no-approve"]'` here, and `--remote-command` below.
2. On the Mac: make sure `ssh hobkin@proxmox-1 true` works with a key and the VM's host key is in `known_hosts` (the link refuses unknown host keys). Then `hobkin pool pair proxmox-1 --ssh hobkin@proxmox-1 --code <code>`, adding for example `--remote-command '/home/hobkin/.bun/bin/bun /home/hobkin/hobkin-app/packages/hobkin/src/cli/main.mjs worker op'` when `hobkin` is not on that PATH, and `hobkin pool allow proxmox-1 <checkout path>`.
3. A1: `hobkin session --tier mid --machine proxmox-1 --revision HEAD --cwd <checkout> --title "Where am I"` with the brief "Report this machine's hostname and the project's git revision." Compare the report with `hostname` and `git rev-parse HEAD` on the VM and on the Mac. Observe the host's automatic dispatch first. A manual `hobkin pool tick` does not prove automatic dispatch.
4. A4 and A5 over SSH, on the same VM: a brief that edits a tracked file (its patch comes back, and the Mac checkout stays as it was), and a naturally running task whose dedicated test SSH connection drops after acceptance. Keep the VM network, other jobs and interactive logins working; verify the original job ID and one execution on reconnect.
5. For A2 use one suitably sized worker with an effective limit of at least two. The older ten-machine procedure belongs to A16 only, and only when those machines are explicitly available.

### Enabling a paired worker for window launches

Upgrade the worker runtime and its pinned Pi SDK together. On a worker with a custom ordinary launcher, run `hobkin worker init --profiles sdk` as the existing worker user, in the same worker home. Do not reset the pairing or change its agent command. On the Mac, `hobkin pool refresh <name>` reads the newly advertised roles. To turn the roles off again, use `hobkin worker init --profiles off` on the worker and refresh on the Mac. None of these steps authorizes a job.

On 2026-12-03 the Mac still listed only `hobkin-pool-102`, last seen on `0.4.1` with one free slot and no protected roles. It was **not upgraded** for the local verification. The VM’s real ordinary job and returned patch do not prove the new launch routes.

### Named workspaces and project tests: rollout boundary

An empty worker folder and a copy of a Mac project are different inputs. Only the latter needs a project grant and a committed revision. A project snapshot can contain secrets that were committed to that project; selecting a folder is not a secret scanner. The testing option is for builds and checks in a disposable offline copy, not a shell logged into the worker, a deployment or a long-running server. Dependencies must already be available to the test environment. Existing file-only chats and helpers do not gain command execution when a worker is upgraded.

In Manual, the ⌘N checkbox reads inventory only when checked. The local worker tests used an empty workspace with a nonexistent Mac home and no project grant; two turns kept their files without sending a bundle. For a granted project, only its committed source went on the first turn. Changing workspace name, source or worker clears the build/test selection. The model sees command output; the user’s chat independently shows the exit and bounded output for the latest four commands. The local integrated run passed 96 runtime and 55 host/window checks, plus typechecking. Native Podman execution is not included in those counts.

On a prepared Linux worker, use its existing non-root account and worker home: `hobkin worker init --profiles sdk --test-image sha256:<local image ID>` runs the offline check before enabling testing chats. A tag is not an image ID. Refresh that destination on the Mac. `hobkin worker init --test-image off` followed by another refresh removes testing without unpairing the worker. A successful setup check enables the option; the user must still select **Allow builds and tests** for a new chat.

Read-only preflight on 2026-12-03: VM 102 runs Debian 13, with about 25 GiB available, cgroup v2 and subordinate UID/GID ranges for the unprivileged worker. Podman, uidmap and crun were not installed. Its normal Pi sign-in is separate from that test environment. A local fixture or an advertised capability does not establish that a real Linux project test has run.

## Evidence kinds

Tests in `packages/hobkin/test/pool-*.test.mjs` run real worker processes on this Mac in temporary folders, over the local link, with a stub agent (`test/fixtures/pool-agent.mjs`). That is simulated evidence: it proves the coordinator, the protocol and the worker, not SSH, a Linux VM, Pi on another machine or ten real computers. Real-machine checks are listed in the report and stay open until someone runs them.

For A9–A11 the protected-role tests use separate worker processes, the installed Pi SDK and synthetic model replies. The Mac window command handler and real coordinator returned two messages to the same conversation, reopening the coordinator between them. A scripted local parent received one owned child’s result, and its second turn could not reuse the grant. For Ludicrous mode, the conductor accepted one authenticated, scoped proposal on the run branch; an unknown stop did not count as settled. The integrated check passed 62 host/window tests, 143 runtime tests and the TypeScript check. These are local process and mounted UI checks, not native-window or Linux SSH observations.

On 2026-12-02 at 766a2d352 the five pool files passed 44 of 44, three runs in a row: acceptance under the original A1–A6 definitions (7; the old A2 corresponds to today’s A16), the coordinator against in-memory workers (10), the worker (14), placement (8) and source (5). An export of that commit passed them again with cli-session, cli-session-log, cli-main and cli-application (182 of 182).

### First-prompt handoff (A17): local evidence

The mounted ⌘N form submitted one `hobkin.auto` request and opened the returned chat. A separate process-level check used the production command handler, Fast RPC protocol, durable store and a detached local worker with synthetic model replies. A simple answer created no pool job. A project request used an already-authorized commit, without a second copy from the Mac. Retrying the request found its original first turn, and the follow-up read both the earlier reply and the worker file. The seeded, manually pinned, Auto and follow-up jobs each executed once; only the seed carried source. The worker reuses verified bundle bytes, **not** another agent’s working directory. A workspace seeded before the worker retained those bytes needs a new transfer approval.

The focused run passed 93 window/host and 169 runtime checks. In one local fixture run the first project reply took 1,277 ms with a manual pin and 1,577 ms with Auto. This is one comparison using synthetic replies, not a subscription or VM benchmark. A17 still needs a real first Send in the native window and an updated Linux worker. No model login, worker setting or live job was changed for these checks.

## Open

- A1 proves automatic dispatch and delivery for an uninterrupted SSH job. Recovery after an interrupted connection remains open. Plain Mac Git was working at the A1 check (`2.54.0`); `DEVELOPER_DIR=/Library/Developer/CommandLineTools` also worked (`2.50.1`).
- A brief sent to another machine stays under 120 KB: the worker hands Pi the prompt as one command-line argument, and Linux takes at most 128 KB in one.
- Job folders on a worker, workspaces included, are never removed.
- Settings manages destinations; it does not provision machines or start, stop or reassign pool jobs. The original live VM proofs above are for ordinary delegation only. A9–A11 still require an updated worker, explicit UI approval and live verification.
