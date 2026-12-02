# Compute pool: working notes

Decisions made while building S1–S4 (2026-12-02). The spec records intent; this file records how it was built.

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

Worker job states: `accepted → running → finished | failed | cancelled | interrupted`. `interrupted` means the runner died without an end (the worker restarted); it is reported, never run again.

## Jobs on the Mac

A job is `runtime/pool/jobs/<job-id>.json`, written by rename. Its id is assigned before anything is sent. States: `queued → sending → accepted → running → finished | failed | cancelled | refused | interrupted`.

- **Placement** is a pure function of the job, the machines and the jobs (`placement.mjs`). A pinned job only ever goes to its machine and waits for it while it is offline, busy or missing a tool. An unpinned job goes to the least busy eligible machine with a free slot, or waits with the reason. A job is refused outright, before anything is sent, when its machine is not paired or was revoked, or when no machine it may use is allowed its project. Placement never changes the destination or the tools the job asked for.
- **Slots**: a job holds its machine's slot from `sending` until it ends, including while contact is lost, since it may still be running there.
- **Lost contact** makes the outcome unknown, not failed: the job keeps its machine and its slot, shows `contact.lost`, and on reconnect the coordinator asks for that job id before anything else. A job lost during `sending` is asked about first and sent again only to the same machine, under the same id, which the worker deduplicates.
- **Cancel** sets `cancel.state = pending` and stays pending, connected or not, until the worker's record shows the stop (`confirmed`) or an end that came first (`too-late`).
- **Source**: with `--revision`, the coordinator fetches that one commit, depth 1, from the checkout into a temporary repository and bundles it (about 10 MB for hobkin-app). The checkout, its refs and its config are only read. The worker marks the commit shallow, fetches the bundle and checks it out detached, so its `HEAD` is the same commit. Uncommitted files never travel; the CLI says so when there are any.
- **Patch**: after the agent ends, the worker stages everything in its workspace and returns `git diff --cached --binary <revision>`. The coordinator saves it beside the job and names it in the report. Nothing applies it.
- **What travels**: the brief, the tools it needs, the revision and its source, the model the tier names. Never the user's directions, memories, credentials, integrations or home. The worker runs the agent with its own login.

## Ordinary delegation

`hobkin session --tier <tier> --machine <name|any> [--needs tool,…] [--revision <rev>]` saves the brief as today, records the session's start as today, and creates a pool job instead of a session request (an older host never sees it, so it cannot run it locally by mistake). The brief sent to the worker ends with "your last reply is your report". When the job ends, its report is written where the session's report goes and the session's end is recorded, so the conversation that started it hears of it exactly as of a local session. With no machine named, nothing changes.

## Evidence kinds

Tests in `packages/hobkin/test/pool-*.test.mjs` run real worker processes on this Mac in temporary folders, over the local link, with a stub agent (`test/fixtures/pool-agent.mjs`). That is simulated evidence: it proves the coordinator, the protocol and the worker, not SSH, a Linux VM, Pi on another machine or ten real computers. Real-machine checks are listed in the report and stay open until someone runs them.
