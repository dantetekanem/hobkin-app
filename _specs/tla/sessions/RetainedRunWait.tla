---- MODULE RetainedRunWait ----
EXTENDS Naturals
\* models: packages/hobkin/src/cli/runtime.mjs, packages/hobkin/src/cli/session-jobs.mjs, packages/hobkin/src/cli/application.mjs
VARIABLES phase, reports, due, free
vars == <<phase, reports, due, free>>
\* words: A single already admitted session can produce a retained waiting receipt.
Init == phase = "running" /\ reports = 0 /\ due = FALSE /\ free = FALSE
\* words: A retained receipt releases the session's place without reporting completion.
\* code: packages/hobkin/src/cli/runtime.mjs:767
Wait == phase = "running" /\ phase' = "waiting" /\ reports' = reports
        /\ due' = FALSE /\ free' = TRUE
\* words: Time can pass and other jobs can occupy or release the available place.
\* code: packages/hobkin/src/cli/application.mjs:1831
Environment == phase = "waiting" /\ due' \in BOOLEAN /\ free' \in BOOLEAN
               /\ UNCHANGED <<phase, reports>>
\* words: Only a due waiting receipt with capacity can resume.
\* code: packages/hobkin/src/cli/runtime.mjs:732
Resume == phase = "waiting" /\ due /\ free /\ phase' = "running"
          /\ reports' = reports /\ UNCHANGED <<due, free>>
\* words: Stop wins only while the receipt is still waiting.
\* code: packages/hobkin/src/cli/runtime.mjs:811
Stop == phase = "waiting" /\ phase' = "interrupted" /\ reports' = 1
        /\ UNCHANGED <<due, free>>
\* words: A normal nonquiet completion records one final report.
\* code: packages/hobkin/src/cli/runtime.mjs:789
Finish == phase = "running" /\ phase' = "completed" /\ reports' = 1
          /\ UNCHANGED <<due, free>>
Next == Wait \/ Environment \/ Resume \/ Stop \/ Finish
\* words: Waiting and running have no final report; terminal records have exactly one.
Safe == /\ phase \in {"running", "waiting", "interrupted", "completed"}
        /\ reports = IF phase \in {"interrupted", "completed"} THEN 1 ELSE 0
\* words: Admission starts without a final report.
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe
\* words: Every modeled change preserves the receipt invariant.
THEOREM StepSafe == Safe /\ Next => Safe'
BY DEF Safe, Next, Wait, Environment, Resume, Stop, Finish
\* words: Neither stopping nor resuming can change a terminal receipt.
THEOREM Terminal == Next => phase \notin {"interrupted", "completed"}
BY DEF Next, Wait, Environment, Resume, Stop, Finish
====
