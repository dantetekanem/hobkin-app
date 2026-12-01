---- MODULE RestoreWaitDisplay ----
EXTENDS TLAPS
\* models: ui/src/features/settings/backup.ts
VARIABLES busy, run, waits
\* words: A snapshot observes one run state or no run.
States == {"running", "queued", "cancelling", "completed", "absent"}
\* words: A restore must wait for an answer or a nonterminal run.
Wait(b, r) == b \/ r \in {"running", "queued", "cancelling"}
\* words: The empty idle snapshot has no wait message.
Init == busy = FALSE /\ run = "absent" /\ waits = FALSE
\* code: ui/src/features/settings/backup.ts:39
\* words: Each observation recomputes the presence of a wait message.
Observe(b, r) == busy' = b /\ run' = r /\ waits' = Wait(b,r)
\* words: Every bounded snapshot may be observed.
Next == \E b \in BOOLEAN, r \in States : Observe(b,r)
\* words: An answering or nonterminal snapshot always displays a wait message and an idle one does not.
Safety == (busy => waits) /\ (run \in {"running", "queued", "cancelling"} => waits) /\ (~busy /\ run \in {"completed", "absent"} => ~waits)
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety
THEOREM StepSafety == Next => Safety'
BY SMT DEF Next, Observe, Safety, Wait, States
====
