---- MODULE PoolCheck ----
\* words: One named check of one commit, asked of one paired machine (098-check-evidence). The Mac sends the check's name and the commit, never a command. The worker takes it only with its isolated runner ready, and runs its own command for that name once, only in that runner and only as the check stood when it was taken. The Mac keeps a pass or a fail only as that run's answer for the commit's own tree, and nothing for a check that was refused, never sent, stopped, lost, out of time or answered for another tree.
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/pool/check.mjs, packages/hobkin/src/cli/pool/worker-ops.mjs, packages/hobkin/src/cli/pool/worker-runner.mjs, packages/hobkin/src/cli/pool/project-runner.mjs, packages/hobkin/src/cli/pool/worker-home.mjs
CONSTANTS Trees, CommitTree
ASSUME CommitIsTree == CommitTree \in Trees
VARIABLES mac, wire, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree
vars == <<mac, wire, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* words: How a run ends with an answer: its command exits 0, exits with another code, or runs out of its time.
Exits == {"pass", "fail", "timeout"}
\* words: Every value is of its kind: where the Mac is, the request on its way, the worker's job, yes or no, a count, an answer and a tree.
TypeOK == /\ mac \in {"start", "asked", "stopping", "kept", "nothing"}
          /\ wire \in {"none", "flying", "gone"}
          /\ worker \in {"none", "taken", "running", "ended"}
          /\ ready \in BOOLEAN /\ same \in BOOLEAN /\ cancel \in BOOLEAN
          /\ runs \in Nat /\ ranReady \in BOOLEAN /\ ranSame \in BOOLEAN
          /\ exit \in {"none"} \cup Exits /\ answerTree \in Trees
          /\ kept \in {"none", "pass", "fail"} /\ keptTree \in Trees
\* words: Nothing was sent, the worker knows no such job, nothing ran and nothing is kept. Its runner may or may not be ready.
Init == /\ mac = "start" /\ wire = "none" /\ worker = "none"
        /\ ready \in BOOLEAN /\ same = TRUE /\ cancel = FALSE
        /\ runs = 0 /\ ranReady = FALSE /\ ranSame = FALSE
        /\ exit = "none" /\ answerTree = CommitTree
        /\ kept = "none" /\ keptTree = CommitTree
\* code: packages/hobkin/src/cli/pool/check.mjs:110
\* words: The Mac sends the check's name and the commit's bundle to the machine that answered as the paired worker.
Send == /\ mac = "start"
        /\ mac' = "asked" /\ wire' = "flying"
        /\ UNCHANGED <<worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/check.mjs:138
\* words: The request is lost on the way and never reaches the worker.
Drop == /\ wire = "flying"
        /\ wire' = "gone"
        /\ UNCHANGED <<mac, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:445
\* words: The worker refuses it and keeps nothing: it has no isolated runner ready, keeps no check by that name, has no free slot, or is from before named checks.
Refuse == /\ wire = "flying" /\ worker = "none"
          /\ wire' = "gone"
          /\ UNCHANGED <<mac, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:471
\* words: The worker takes it with its runner ready, and the job keeps the check as it stands now.
Take == /\ wire = "flying" /\ worker = "none" /\ ready
        /\ wire' = "gone" /\ worker' = "taken" /\ same' = TRUE
        /\ UNCHANGED <<mac, ready, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/check.mjs:110
\* words: A copy of the same request, under the same id, arrives again later, as a send that is tried again can.
Again == /\ mac # "start" /\ wire = "gone"
         /\ wire' = "flying"
         /\ UNCHANGED <<mac, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:442
\* words: The worker already has that job, running or ended: it answers with its receipt and starts nothing.
Duplicate == /\ wire = "flying" /\ worker # "none"
             /\ wire' = "gone"
             /\ UNCHANGED <<mac, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/check.mjs:140
\* words: The Mac asks after it and the worker knows no such job: it was refused, never arrived or has not arrived yet. The Mac keeps nothing, and a request still on its way may yet be taken.
Unknown == /\ mac = "asked" /\ worker = "none"
           /\ mac' = "nothing"
           /\ UNCHANGED <<wire, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/check.mjs:165
\* words: The user stops it on the Mac while it is followed.
Stop == /\ mac = "asked"
        /\ mac' = "stopping"
        /\ UNCHANGED <<wire, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:384
\* words: The stopping Mac asks the worker to cancel, and the worker records it on a job that has not ended.
AskCancel == /\ mac = "stopping" /\ worker \in {"taken", "running"} /\ ~cancel
             /\ cancel' = TRUE
             /\ UNCHANGED <<mac, wire, worker, ready, same, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-runner.mjs:249
\* words: The runner begins and finds a cancel, a check changed or taken off since the job took it, or no ready runner: the job ends and nothing ran.
Withhold == /\ worker = "taken" /\ (cancel \/ ~same \/ ~ready)
            /\ worker' = "ended"
            /\ UNCHANGED <<mac, wire, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-runner.mjs:266
\* words: The runner runs the check as it was taken, once, in the isolated runner it found ready.
Begin == /\ worker = "taken" /\ ~cancel /\ same /\ ready
         /\ worker' = "running" /\ runs' = runs + 1 /\ ranReady' = ready /\ ranSame' = same
         /\ UNCHANGED <<mac, wire, ready, same, cancel, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-runner.mjs:275
\* words: The run ends with an exit code or out of its time, also after a cancel that came too late, and the worker writes its answer with a tree: the commit's own or, from a worker that is wrong, any other.
Finish(e, t) == /\ worker = "running"
                /\ worker' = "ended" /\ exit' = e /\ answerTree' = t
                /\ UNCHANGED <<mac, wire, ready, same, cancel, runs, ranReady, ranSame, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-runner.mjs:269
\* words: The cancel stops the run before it ends: its container is removed and there is no answer.
Stopped == /\ worker = "running" /\ cancel
           /\ worker' = "ended"
           /\ UNCHANGED <<mac, wire, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:60
\* words: The runner dies before the end: the job ends as interrupted, never runs again and has no answer.
Crash == /\ worker \in {"taken", "running"}
         /\ worker' = "ended"
         /\ UNCHANGED <<mac, wire, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/check.mjs:201
\* words: The Mac reads an ended job's answer, an exit code for the commit's own tree, and keeps it as a pass or a fail.
Keep == /\ mac = "asked" /\ worker = "ended" /\ exit \in {"pass", "fail"} /\ answerTree = CommitTree
        /\ mac' = "kept" /\ kept' = exit /\ keptTree' = answerTree
        /\ UNCHANGED <<wire, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree>>
\* code: packages/hobkin/src/cli/pool/check.mjs:191
\* words: The Mac reads an ended job with no exit code, or an answer for another tree, and keeps nothing.
Discard == /\ mac = "asked" /\ worker = "ended" /\ (exit \notin {"pass", "fail"} \/ answerTree # CommitTree)
           /\ mac' = "nothing"
           /\ UNCHANGED <<wire, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/check.mjs:169
\* words: The Mac stops waiting: contact was lost past its patience, or the stop it asked for is over. It keeps nothing, whatever the worker does next.
GiveUp == /\ mac \in {"asked", "stopping"}
          /\ mac' = "nothing"
          /\ UNCHANGED <<wire, worker, ready, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/project-runner.mjs:167
\* words: The isolated runner goes away, or stops answering as it did when it was enabled.
RunnerGoes == /\ ready
              /\ ready' = FALSE
              /\ UNCHANGED <<mac, wire, worker, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-ops.mjs:409
\* words: The isolated runner answers again as it did when it was enabled.
RunnerBack == /\ ~ready
              /\ ready' = TRUE
              /\ UNCHANGED <<mac, wire, worker, same, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* code: packages/hobkin/src/cli/pool/worker-home.mjs:313
\* words: The worker's user changes the check's command, folder or limits, takes it off, or enables another runner.
Edit == /\ same
        /\ same' = FALSE
        /\ UNCHANGED <<mac, wire, worker, ready, cancel, runs, ranReady, ranSame, exit, answerTree, kept, keptTree>>
\* words: The Mac sends, follows, stops, reads or gives up; a request may arrive again; the worker takes, refuses or answers a copy with its receipt, runs once or not at all, and ends; the runner and the check's settings change at any time.
Next == \/ Send \/ Drop \/ Refuse \/ Take \/ Again \/ Duplicate \/ Unknown \/ Stop \/ AskCancel \/ Withhold \/ Begin
        \/ \E e \in Exits, t \in Trees : Finish(e, t)
        \/ Stopped \/ Crash \/ Keep \/ Discard \/ GiveUp \/ RunnerGoes \/ RunnerBack \/ Edit
\* words: The command runs at most once, however its answers were lost, asked after or its request arrived again.
OnceOnly == runs <= 1
\* words: The command ran only in a ready isolated runner, as the check stood when the job was taken. Nothing runs on the machine in its place.
NoRunWithoutRunner == runs > 0 => ranReady /\ ranSame
\* words: A kept result is the Mac's own reading of a run that ended with an exit code on the commit's own tree.
KeptOnlyChecked == kept # "none" => mac = "kept" /\ keptTree = CommitTree /\ kept = exit /\ runs = 1
\* words: A check the Mac did not read as such an answer keeps nothing: refused, never sent, lost, stopped, out of time or for another tree.
NothingKeptOtherwise == mac # "kept" => kept = "none"
\* words: A check the user stopped is never kept, even when its cancel came too late to stop it.
StoppedNeverKept == cancel => kept = "none"
\* words: Only a run that ended has an answer.
AnswerAfterRun == exit # "none" => runs = 1 /\ worker = "ended"
\* words: A job not yet begun has not run, and a running one has run once.
RunsFollowWorker == (worker \in {"none", "taken"} => runs = 0) /\ (worker = "running" => runs = 1)
\* words: A cancel is asked for only once the user stopped the check.
CancelOnlyStopped == cancel => mac \in {"stopping", "nothing"}
\* words: A check runs once, only in its isolated runner, and is kept only as its own answer for the commit's tree.
Safe == TypeOK /\ OnceOnly /\ NoRunWithoutRunner /\ KeptOnlyChecked /\ NothingKeptOtherwise /\ StoppedNeverKept /\ AnswerAfterRun /\ RunsFollowWorker /\ CancelOnlyStopped
THEOREM InitialSafety == Init => Safe
BY CommitIsTree DEF Init, Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped
THEOREM PreserveSafety == Safe /\ Next => Safe'
<1>1. Safe /\ Send => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Send
<1>2. Safe /\ Drop => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Drop
<1>3. Safe /\ Refuse => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Refuse
<1>4. Safe /\ Take => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Take
<1>5. Safe /\ Again => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Again
<1>6. Safe /\ Duplicate => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Duplicate
<1>7. Safe /\ Unknown => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Unknown
<1>8. Safe /\ Stop => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Stop
<1>9. Safe /\ AskCancel => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, AskCancel
<1>10. Safe /\ Withhold => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Withhold
<1>11. Safe /\ Begin => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Begin
<1>12. ASSUME NEW e \in Exits, NEW t \in Trees PROVE Safe /\ Finish(e, t) => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Finish
<1>13. Safe /\ Stopped => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Stopped
<1>14. Safe /\ Crash => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Crash
<1>15. Safe /\ Keep => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Keep
<1>16. Safe /\ Discard => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Discard
<1>17. Safe /\ GiveUp => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, GiveUp
<1>18. Safe /\ RunnerGoes => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, RunnerGoes
<1>19. Safe /\ RunnerBack => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, RunnerBack
<1>20. Safe /\ Edit => Safe'
  BY DEF Safe, TypeOK, Exits, OnceOnly, NoRunWithoutRunner, KeptOnlyChecked, NothingKeptOtherwise, StoppedNeverKept, AnswerAfterRun, RunsFollowWorker, CancelOnlyStopped, Edit
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19, <1>20 DEF Next
====
