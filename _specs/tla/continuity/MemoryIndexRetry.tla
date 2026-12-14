---- MODULE MemoryIndexRetry ----
\* models: packages/hobkin/src/cli/memory-index.mjs, packages/hobkin/src/cli/application.mjs
\* words: One index host, two observed changes and one possible problem reason; clock gates abstract elapsed time. Health writes succeed, and a restart retains durable health but loses transient index state and notices.
EXTENDS Naturals

\* words: Track observed and indexed revisions, clock gates, durable health and notice history.
VARIABLES seen, indexed, phase, quiet, retry, problem, note, announced

\* words: List every variable in the state.
vars == <<seen,indexed,phase,quiet,retry,problem,note,announced>>

\* words: The host is idle with no observed change, health problem or pending note.
Init == /\ seen = 0 /\ indexed = 0 /\ phase = "idle" /\ quiet = FALSE /\ retry = FALSE
        /\ problem = FALSE /\ note = FALSE /\ announced = 0

\* code: packages/hobkin/src/cli/memory-index.mjs:203
\* words: Observe a newer file signature and restart the quiet window.
Observe == /\ phase = "idle" /\ seen < 2 /\ seen' = seen+1 /\ quiet' = FALSE
           /\ UNCHANGED <<indexed,phase,retry,problem,note,announced>>

\* code: packages/hobkin/src/cli/memory-index.mjs:208
\* words: Enough time has passed since the last observed file change.
Quiet == /\ ~quiet /\ quiet' = TRUE /\ UNCHANGED <<seen,indexed,phase,retry,problem,note,announced>>

\* code: packages/hobkin/src/cli/memory-index.mjs:209
\* words: The retry delay for a failed pass has elapsed.
RetryElapsed == /\ retry /\ retry' = FALSE /\ UNCHANGED <<seen,indexed,phase,quiet,problem,note,announced>>

\* code: packages/hobkin/src/cli/memory-index.mjs:211
\* words: A quiet, changed signature starts a pass outside the retry delay.
StartPass == /\ phase = "idle" /\ quiet /\ ~retry /\ seen # indexed /\ phase' = "pass"
             /\ UNCHANGED <<seen,indexed,quiet,retry,problem,note,announced>>

\* code: packages/hobkin/src/cli/memory-index.mjs:212
\* words: A successful pass brings the index up to date and clears the problem episode.
Complete == /\ phase = "pass" /\ phase' = "idle" /\ indexed' = seen /\ problem' = FALSE /\ announced' = 0
            /\ UNCHANGED <<seen,quiet,retry,note>>

\* code: packages/hobkin/src/cli/memory-index.mjs:270
\* words: A failed pass saves the health problem and delays retry, announcing only a new episode.
Fail == /\ phase = "pass" /\ phase' = "idle" /\ retry' = TRUE /\ problem' = TRUE
        /\ note' = IF problem THEN note ELSE TRUE
        /\ announced' = IF problem THEN announced ELSE announced+1
        /\ UNCHANGED <<seen,indexed,quiet>>

\* code: packages/hobkin/src/cli/application.mjs:906
\* words: Refresh consumes the pending index notice once.
Take == /\ note /\ note' = FALSE /\ UNCHANGED <<seen,indexed,phase,quiet,retry,problem,announced>>

\* code: packages/hobkin/src/cli/memory-index.mjs:176
\* words: A fresh index host forgets transient gates and notes, but the durable problem remains.
Restart == /\ phase = "idle" /\ (seen # 0 \/ retry \/ note)
           /\ seen' = 0 /\ indexed' = 0 /\ quiet' = FALSE /\ retry' = FALSE /\ note' = FALSE
           /\ UNCHANGED <<phase,problem,announced>>

\* words: The indexer observes files, waits out gates, runs a pass, delivers a note, or reopens.
Next == Observe \/ Quiet \/ RetryElapsed \/ StartPass \/ Complete \/ Fail \/ Take \/ Restart

\* words: Start idle and allow these indexer transitions or no change.
Spec == Init /\ [][Next]_vars

\* words: One continuing instance of the same health problem produces at most one announcement.
NotifyOnce == announced <= 1

\* words: A pass runs only for a changed signature after the quiet and retry gates permit it.
PassGate == phase = "pass" => quiet /\ ~retry /\ seen # indexed
====
