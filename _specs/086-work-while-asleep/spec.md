---
{
  "id": "086-work-while-asleep",
  "title": "Work while the Mac sleeps",
  "kind": "work",
  "status": "doing",
  "depends": ["085-compute-pool"],
  "updated": "2026-12-03"
}
---
# Work while the Mac sleeps

## Outcome

Work the user sent to a paired machine keeps starting and finishing while the Mac is asleep. The user lets a machine hold a line of jobs beyond its slots. The Mac hands those jobs over while it is awake, and the machine starts each one by itself as a slot frees, with no word from the Mac. When the Mac wakes, each job's report and patch come back to whoever asked, once. This answers the open question of [085-compute-pool](../085-compute-pool/spec.md): unattended queue progress is required, and the user said so on 2026-12-03 ("fixing the work while sleep issue ... that is definitely something I want to do").

## Decisions

- **What was missing.** The Mac already stays awake while idle (`caffeinate -i -s` for the host's whole life). A closed lid or a manual sleep still stops it. A job a worker accepted keeps running then, but the Mac is the only coordinator, and it sent a job only to a machine with a free slot. So with one one-slot worker and three jobs, the second and third waited for the Mac to wake.
- **The worker holds a line.** A machine has a line limit beside its slots, set by the user on the Mac, 0 by default. With a limit above 0 the Mac sends an ordinary job to a machine whose slots are busy, up to that many, and the worker keeps each one as `waiting`: its brief and source are in its job folder, its record is in the worker's store, and no process runs for it. With the limit at 0 nothing changes: the Mac sends nothing beyond the slots and the worker refuses what comes anyway, as before.
- **Who starts a waiting job.** The worker does, oldest first, when fewer jobs run than its slots allow: the runner of the job that just ended starts the next one before it exits, and every request the Mac makes about a job does the same. Each accept names the Mac's slot limit for that machine, and the worker runs no more than the smaller of that and its own, so a line never lets a machine run more at once than the user allowed.
- **One coordinator, nothing new off the Mac.** The Mac still decides where a job goes, checks who the machine is and whether it may have the project before anything leaves, and collects every result. No pairing token, credential, database or dispatch authority moves to another machine. A standing coordinator on the always-on machine would start work with the Mac off too, but it puts tokens and dispatch authority there and makes two coordinators possible, so it was not built (see Open questions).
- **What leaves earlier.** A waiting job's brief and source leave the Mac when it is accepted, not when it starts. That is the same machine and the same project grant as today, checked at the same moment, but the job may start hours later. A grant taken back in between reaches the worker only when the Mac does (below).
- **Once only.** A job's id is still assigned before it is sent, and the worker still answers the same id with the same receipt. A waiting job has run zero times and holds no runner. It becomes `accepted` with a runner exactly once, and only a runner whose job is `accepted` under its own process id may begin, so no job starts twice.
- **Cancel.** A cancel for a waiting job ends it on the worker at once as `cancelled`, with the stop in its record, and it never starts. On the Mac the cancel stays pending until that record is read, as for a running job.
- **Revoke and deny.** Revoking a machine, or taking a project back from it, already stops new jobs going there. Now the Mac also takes back the jobs still waiting in that machine's line, the next time it reaches the worker: a new request, `withdraw`, ends a job only if it has not started. A job that had already started carries on to its end, as 085 decided. A job taken back ends on the Mac as cancelled, saying it never ran and why, and its caller is told. It is not sent elsewhere by itself.
- **A worker reset.** A waiting job starts only while the coordinator that sent it still holds the worker under the same pairing. After `hobkin worker init --reset` it ends as interrupted, having never run.
- **A runner or a worker that dies.** A job whose runner dies ends as interrupted and is never run again, as in 085. The jobs waiting behind it are kept. Nothing on the worker watches the line, so they start on the next request from the Mac, not before. The same holds after the worker machine restarts.
- **A job in a line stays with its machine.** The Mac counts a machine's line when it places a job, and prefers a machine with a free slot over a place in a line. Once a job is in a line it waits there even if another machine frees first.
- **Only ordinary jobs wait in a line.** A worker chat turn, an owned subagent and a Ludicrous packet (085 A9–A11) still need a free slot. Their checks are made right before they run and are not made again by a worker alone.
- **Older versions.** The protocol version is unchanged, so a worker from before this change keeps working as it did. A worker says in its hello whether it holds a line. The Mac sends nothing beyond the slots of one that does not, and the waiting job says to update hobkin there. A coordinator from before this change never asks for a place in a line, so a new worker refuses its job beyond the slots with the same words as before.
- **What a person sees.** A job in a line is `accepted`, never `running`, with the machine's name and how many jobs are ahead of it in that line. Lowering a machine's line limit does not take back jobs already in its line.

## Out of scope

- Moving hobkin's whole home to an always-on machine, handing the Work queue to the pool at night, and a standing coordinator on another machine. Each is an open question below; none is built.
- Starting a machine's line again by itself after that machine restarts.
- A line for worker chats, owned subagents and Ludicrous packets.
- Upgrading the paired worker. It still runs 0.4.1 and is upgraded separately, on the user's word.

## Acceptance

- A1. With every machine's line limit at 0, the default, a job beyond a machine's slots waits on the Mac and is sent only when a slot frees, and a worker refuses a job sent beyond its slots.
- A2. With a line limit of 2 on a one-slot machine, three jobs submitted while the Mac is awake all run to their end on that machine, one at a time, in the order they were accepted, while the Mac sends nothing at all.
- A3. When the Mac comes back, each of those jobs has its result and its patch on the Mac and its caller is told once. Each job ran once.
- A4. A job waiting in a machine's line can be cancelled and then never starts. The cancel shows as confirmed only after the worker's record says it stopped.
- A5. When the runner of a running job is killed while two jobs wait, the killed job is reported as interrupted and is not run again, and the two waiting jobs each run once.
- A6. After the machine is revoked, or its project is taken back, the jobs still waiting there never start once the Mac reaches the worker, their callers are told they never ran, and no new job goes there. A job already running there ends normally.
- A7. Beyond the line's limit a job waits on the Mac and says that the slots are busy and the line is full. In `hobkin pool jobs`, a job in a line names its machine and how many jobs are ahead of it, and is not `running`.
- A8. In the window's Delegated agents list, a job in a line reads as waiting in line on its machine with how many are ahead, never as running.
- A9. `hobkin pool line <machine> <n>` sets a machine's line limit from 0 to 64 and refuses anything else. `hobkin pool list` shows it.
- A10. In Settings → External compute, each worker shows its line limit beside its slots, and the user can change it there. The change reaches the same registry placement reads.
- A11. A worker from before this change is never sent a job beyond its slots, and the waiting job says the worker must be updated. A worker given a job beyond its slots by a coordinator that asks for no line refuses it with the reason, and runs nothing.
- A12. On the real paired worker, with the Mac really asleep, queued jobs start and finish, and their reports reach the conversation once after waking.

## Proof

Formal coverage: [`WorkerLine.tla`](../tla/pool/WorkerLine.tla) and [`WorkerLine.cfg`](../tla/pool/WorkerLine.cfg) model the worker's job states with the line (`AcceptNow`, `AcceptToLine`, `Promote`, `Drop`, `Begin`, `Finish`, `Crash`, `Cancel`, `Withdraw`, `Reset`) for three jobs, one slot and a line of two. They check that no job begins twice (`OnceOnly`), that no more jobs hold a slot than the slots allow (`WithinSlots`), that the line stays within its limit (`WithinLimit`), that a waiting job has never run (`WaitingNeverRan`), and that no job gets a runner while one accepted before it still waits (`InOrder`). `hobkin proof check` ran it with TLC 1.7.4 in a temporary home on 2026-12-03: 1,074 distinct states, every rule holds and every action fired. It has no TLAPS proof, so it covers that small world only. The model is about the worker's record, not the processes behind it, and it leaves out jobs that ask for no line; the tests below run the real processes.

The tests run real `hobkin worker` processes on this Mac in temporary homes over the local link, with the stub agent in place of Pi, and the Mac's sleep is the coordinator not being ticked. That is simulated evidence, as in 085: it proves the coordinator, the protocol and the worker, not SSH, Linux, Pi on another machine or a real sleep.

- A1. `packages/hobkin/test/pool-line-acceptance.test.mjs` › "A1: with no line allowed a second job stays on the Mac until the slot frees, and a worker refuses one sent beyond its slots"
- A2. `packages/hobkin/test/pool-line-acceptance.test.mjs` › "A2: three jobs handed to a one-slot worker with a line run to their end there, one at a time and in order, while the Mac is silent"
- A3. `packages/hobkin/test/pool-line-acceptance.test.mjs` › "A3: when the Mac comes back each job's result and patch are collected, its caller is told once, and nothing ran twice"
- A4. `packages/hobkin/test/pool-line-acceptance.test.mjs` › "A4: a job cancelled while it waits in a line never starts, and only the worker's record confirms the cancel"
- A5. `packages/hobkin/test/pool-line-acceptance.test.mjs` › "A5: a runner killed with jobs waiting leaves its job interrupted, and the waiting jobs each run once"
- A6. `packages/hobkin/test/pool-line-acceptance.test.mjs` › "A6: revoking the machine or taking its project back takes waiting jobs back before they start, and nothing new goes there"
- A7. `packages/hobkin/test/pool-line-acceptance.test.mjs` › "A7: beyond the line's limit a job waits on the Mac and says why, and a job in a line says where it is and how many are ahead"
- A8. `ui/test/pool-line.test.ts` › "a job in a line reads as waiting in line on its machine with how many are ahead, never as running"
- A9. `packages/hobkin/test/pool-line-acceptance.test.mjs` › "A9: hobkin pool line sets a machine's line limit from 0 to 64 and shows it in the list"
- A10. `ui/test/pool-line.test.ts` › "Settings shows each worker's line beside its slots and changes it in the registry placement reads"
- A11. `packages/hobkin/test/pool-line-acceptance.test.mjs` › "A11: a worker from before the line gets nothing beyond its slots and the job says to update it, and a coordinator from before it is refused as today"
- A12. check: upgrade the paired worker, set its line to 2 with `hobkin pool line`, send three ordinary jobs, wait until the first runs and the other two show as waiting in line, then close the Mac's lid. Open it after the three should have ended. On the worker, each job's `startedAt` and `endedAt` fall inside the sleep and no two overlap. On the Mac, each report reaches its conversation once and `hobkin pool jobs` shows one execution each.

## Steps

- [x] S1 (A1, A2, A4, A5, A11). The worker holds a line: an accept may ask for a place in it, a waiting job starts by itself when a slot frees, a cancel or a withdraw ends one that has not started, and the hello says the worker can do this.
- [x] S2 (A1, A2, A3, A4, A5, A6, A7, A9, A11). The Mac counts the line: the per-machine limit and `hobkin pool line`, placement, the accept that asks for a place, what the job says while it waits there, and taking waiting jobs back after a revoke or a deny.
- [x] S3 (A8, A10). The window: a job in a line in the Delegated agents list, and the line limit beside slots in Settings → External compute.
- [x] S4 (A2, A5). The model of the worker's line, checked with TLC.
- [ ] S5 (A12). The real machine: upgrade the worker on the user's word, then run the check with the Mac asleep.

## Open questions

- **Should hobkin's whole home move to an always-on machine?** A headless `hobkin serve` there, with the Mac app as a client, would keep everything running with the Mac off: chat, routines, Work mode and the pool. It costs the most: the database, memories, credentials and integrations would live on that machine, every Mac-only tool (the browser, the calendar, local files and checkouts) would need a way back to the Mac, and the app would need a remote mode. The line built here needs none of that and covers delegated jobs only.
- **Should the Work queue go to the pool by itself at night?** Work mode's items could be sent to a paired worker when the Mac is about to sleep, so the queue drains overnight. It costs a decision the user has not made: the standing rule is that external compute needs explicit authorization, and pairing a worker alone is not approval. The options are a per-project switch the user turns on, a nightly prompt that asks each time, or leaving it manual as now. Work items also land branches and merge, which a worker cannot do today; it returns a patch.
- **Should a second coordinator stand on another machine?** It would place and start jobs with the Mac off, including jobs that arrive at night and jobs beyond a line's limit. It costs moving pairing tokens and dispatch authority off the Mac, a rule for which coordinator owns a job when both are up, and a way to hand results back. The line covers what was queued before the Mac slept; it does not take new work while the Mac is off.
- **Should a worker start its line again by itself after it restarts?** Today the waiting jobs are kept and start on the Mac's next request. A unit that runs at boot on the worker would start them at once. It costs installing and maintaining a service on each worker.
- **Should a job taken back after a revoke go to another machine by itself?** Today it ends and its caller is told it never ran. Sending it elsewhere is safe only for a job not pinned to that machine, and it changes where the user's work goes without a word from them.
