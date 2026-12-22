---- MODULE RoutineCompletion ----
\* models: packages/hobkin/src/cli/runner.mjs, packages/hobkin/src/cli/schedules.mjs
\* words: A finite routine can leave the list only after its own verified report commits. Pause, replacement and competing work take precedence.
EXTENDS TLAPS

\* One native invocation. Eligible means enabled, repeating, with an explicit end condition.
\* A signal represents the exact final marker with a useful report and no open question.
\* Definition changes are observed at the serialized version check, not inferred from history.
VARIABLES eligible, stage, signalled, saved, file, busy
vars == <<eligible, stage, signalled, saved, file, busy>>
TypeOK == /\ eligible \in BOOLEAN /\ signalled \in BOOLEAN /\ saved \in BOOLEAN /\ busy \in BOOLEAN
          /\ stage \in {"running", "returned", "settled", "done"}
          /\ file \in {"original", "paused", "replaced", "deleted"}
Init == /\ eligible \in BOOLEAN /\ stage = "running" /\ file = "original"
        /\ signalled = FALSE /\ saved = FALSE /\ busy = FALSE

\* code: packages/hobkin/src/cli/runner.mjs:675
Return == /\ stage = "running" /\ stage' = "returned"
          /\ signalled' \in BOOLEAN /\ (signalled' => eligible)
          /\ UNCHANGED <<eligible, saved, file, busy>>
\* A failed commit, interruption, or ineligible final outcome does not count as saved.
\* code: packages/hobkin/src/cli/runtime.mjs:969
Settle == /\ stage = "returned" /\ stage' = "settled" /\ saved' \in BOOLEAN
          /\ UNCHANGED <<eligible, signalled, file, busy>>
\* code: packages/hobkin/src/cli/runner.mjs:507
Change == /\ stage # "done" /\ file = "original" /\ file' \in {"paused", "replaced"}
          /\ UNCHANGED <<eligible, stage, signalled, saved, busy>>
\* code: packages/hobkin/src/cli/runner.mjs:504
CompetingRun == /\ stage = "settled" /\ ~busy /\ busy' = TRUE
                /\ UNCHANGED <<eligible, stage, signalled, saved, file>>
\* code: packages/hobkin/src/cli/schedules.mjs:256
Finish == /\ stage = "settled" /\ stage' = "done"
          /\ file' = IF signalled /\ saved /\ file = "original" /\ ~busy THEN "deleted" ELSE file
          /\ UNCHANGED <<eligible, signalled, saved, busy>>
Next == Return \/ Settle \/ Change \/ CompetingRun \/ Finish
Spec == Init /\ [][Next]_vars

Safe == file = "deleted" => (stage = "done" /\ eligible /\ signalled /\ saved /\ ~busy)
PreserveEdits == [][(file \in {"paused", "replaced"} => file' = file)]_vars
ClosedLeavesList == (stage = "done" /\ signalled /\ saved /\ ~busy) => file # "original"
Inv == TypeOK /\ (signalled => eligible) /\ Safe /\ ClosedLeavesList

THEOREM CompletionSafety == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Safe, ClosedLeavesList
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Return => Inv' BY SMT DEF Inv, Return, TypeOK, Safe, ClosedLeavesList
  <2>2. Inv /\ Settle => Inv' BY SMT DEF Inv, Settle, TypeOK, Safe, ClosedLeavesList
  <2>3. Inv /\ Change => Inv' BY SMT DEF Inv, Change, TypeOK, Safe, ClosedLeavesList
  <2>4. Inv /\ CompetingRun => Inv' BY SMT DEF Inv, CompetingRun, TypeOK, Safe, ClosedLeavesList
  <2>5. Inv /\ Finish => Inv' BY SMT DEF Inv, Finish, TypeOK, Safe, ClosedLeavesList
  <2>6. Inv /\ UNCHANGED vars => Inv' BY SMT DEF Inv, vars, TypeOK, Safe, ClosedLeavesList
  <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6 DEF Next
<1> QED BY <1>1, <1>2, PTL DEF Spec
====
