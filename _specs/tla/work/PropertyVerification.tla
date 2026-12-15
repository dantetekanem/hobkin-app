---- MODULE PropertyVerification ----
\* models: packages/hobkin/src/cli/work/verification/worker.mjs, packages/hobkin/src/cli/work/verification/evidence.mjs, packages/hobkin/src/cli/work/verification/planner.mjs, packages/hobkin/src/cli/work/verification/background.mjs, packages/hobkin/src/cli/work/verification/commands.mjs, packages/hobkin/src/cli/work/director.mjs
\* words: One exact revision and rule digest. Work and manual verification compete for one home lock. A clock can stop admission, never decide the outcome.
EXTENDS TLAPS

\* The queue is projected onto one rule. The lock is released between visits here; the worker can keep it across rules.
\* Each save is atomic. A crash before a save leaves the preceding saved phase. Engine correctness and OS isolation are assumptions, not proved here.
VARIABLES owner, phase, live, approved, fits, slow, admitted, witness, replayed
vars == <<owner, phase, live, approved, fits, slow, admitted, witness, replayed>>

\* words: The stored phase is separate from what a reader can see when approval changes.
TypeOK == /\ owner \in {"free", "work", "manual"}
          /\ phase \in {"pending", "running", "interrupted", "passed", "violated"}
          /\ approved \in BOOLEAN /\ fits \in {"ready", "busy", "spent"}
          /\ slow \in BOOLEAN /\ live \in BOOLEAN
          /\ admitted \in BOOLEAN /\ witness \in BOOLEAN /\ replayed \in BOOLEAN

Init == /\ owner = "free" /\ phase = "pending" /\ approved = FALSE /\ fits = "ready"
        /\ slow = FALSE /\ admitted = FALSE /\ witness = FALSE /\ replayed = FALSE /\ live = FALSE

\* code: packages/hobkin/src/cli/work/verification/commands.mjs:53
\* words: Only the local approval for this exact digest enables it. Revocation hides an existing result, without killing a run.
Consent == /\ approved' = ~approved
           /\ UNCHANGED <<owner, phase, live, fits, slow, admitted, witness, replayed>>

\* code: packages/hobkin/src/cli/work/verification/background.mjs:58
\* words: Foreground work or the remaining shared planning allowance may make this rule ineligible for the next automatic start.
Opportunity == /\ fits # "spent" /\ fits' \in {"ready", "busy", "spent"}
               /\ UNCHANGED <<owner, phase, live, approved, slow, admitted, witness, replayed>>

\* code: packages/hobkin/src/cli/work/verification/worker.mjs:22
\* words: A contender can acquire the OS transaction only when there is no current holder.
Acquire == /\ owner = "free" /\ owner' \in {"work", "manual"}
           /\ UNCHANGED <<phase, live, approved, fits, slow, admitted, witness, replayed>>

\* code: packages/hobkin/src/cli/work/verification/worker.mjs:28
\* words: On release or process death, the transaction disappears but the last completed write remains.
Release == /\ owner # "free" /\ owner' = "free" /\ live' = FALSE
           /\ UNCHANGED <<phase, approved, fits, slow, admitted, witness, replayed>>

\* code: packages/hobkin/src/cli/work/verification/worker.mjs:81
\* words: A new owner may recover an abandoned claim. An inconclusive tool result needs an explicit retry.
Recover == /\ owner # "free" /\ approved /\ ~live
           /\ (phase = "running" \/ (phase = "interrupted" /\ owner = "manual"))
           /\ phase' = "pending" /\ slow' = FALSE /\ admitted' = FALSE /\ live' = FALSE
           /\ UNCHANGED <<owner, approved, fits, witness, replayed>>

\* code: packages/hobkin/src/cli/work/verification/worker.mjs:105
\* words: The last approval read admits the check. A named manual run can take an unusually slow rule.
Start == /\ owner # "free" /\ approved /\ phase = "pending" /\ (fits = "ready" \/ owner = "manual")
         /\ phase' = "running" /\ live' = TRUE /\ admitted' = (approved /\ (fits = "ready" \/ owner = "manual"))
         /\ UNCHANGED <<owner, approved, fits, slow, witness, replayed>>

\* code: packages/hobkin/src/cli/work/verification/evidence.mjs:35
\* words: A long-running rule can look stalled. Crossing the estimate cannot commit a result or release the lock.
Overrun == /\ live /\ slow' = TRUE
           /\ UNCHANGED <<owner, phase, live, approved, fits, admitted, witness, replayed>>

\* code: packages/hobkin/src/cli/work/verification/worker.mjs:116
\* words: The adapter returned success, a reproduced trace, or no evidence. Unavailable and interrupted are both inconclusive here.
Finish == /\ live /\ live' = FALSE
          /\ phase' \in {"passed", "violated", "interrupted"}
          /\ witness' = (phase' = "violated") /\ slow' = FALSE
          /\ UNCHANGED <<owner, approved, fits, admitted, replayed>>

\* code: packages/hobkin/src/cli/work/verification/worker.mjs:132
\* words: Rerunning a saved trace never replaces its evidence, even if it no longer reproduces.
Replay == /\ owner = "manual" /\ approved /\ phase = "violated" /\ replayed' = TRUE
          /\ UNCHANGED <<owner, phase, live, approved, fits, slow, admitted, witness>>

Next == Consent \/ Opportunity \/ Acquire \/ Release \/ Recover \/ Start \/ Overrun \/ Finish \/ Replay
Spec == Init /\ [][Next]_vars

\* words: No persisted outcome is possible before an authorized start. Stalled is not a verdict.
Authorized == /\ (admitted <=> phase # "pending") /\ (slow => phase = "running")
              /\ (live => (owner # "free" /\ phase = "running"))
\* words: Only a recorded counterexample can support a violation, and a replay cannot erase one.
Preserved == /\ (witness <=> phase = "violated") /\ (replayed => witness)
Inv == TypeOK /\ Authorized /\ Preserved

\* code: packages/hobkin/src/cli/work/verification/worker.mjs:88
\* words: A later idle visit cannot reset the shared planning ceiling for this change.
KeepsBudget == (fits = "spent" => fits' = "spent")
BudgetNotRenewed == [][KeepsBudget]_vars

LEMMA Initial == Init => Inv
  BY DEF Init, Inv, TypeOK, Authorized, Preserved

LEMMA Inductive == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Consent
  BY <1>1 DEF Consent, Inv, TypeOK, Authorized, Preserved
<1>2. CASE Opportunity
  BY <1>2 DEF Opportunity, Inv, TypeOK, Authorized, Preserved
<1>3. CASE Acquire
  BY <1>3 DEF Acquire, Inv, TypeOK, Authorized, Preserved
<1>4. CASE Release
  BY <1>4 DEF Release, Inv, TypeOK, Authorized, Preserved
<1>5. CASE Recover
  BY <1>5 DEF Recover, Inv, TypeOK, Authorized, Preserved
<1>6. CASE Start
  BY <1>6 DEF Start, Inv, TypeOK, Authorized, Preserved
<1>7. CASE Overrun
  BY <1>7 DEF Overrun, Inv, TypeOK, Authorized, Preserved
<1>8. CASE Finish
  BY <1>8 DEF Finish, Inv, TypeOK, Authorized, Preserved
<1>9. CASE Replay
  BY <1>9 DEF Replay, Inv, TypeOK, Authorized, Preserved
<1>10. CASE UNCHANGED vars
  BY <1>10 DEF vars, Inv, TypeOK, Authorized, Preserved
<1>11. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next

THEOREM AlwaysSafe == Spec => []Inv
  BY Initial, Inductive, PTL DEF Spec

THEOREM NoReset == Spec => BudgetNotRenewed
<1>1. [Next]_vars => [KeepsBudget]_vars
  BY DEF Next, Consent, Opportunity, Acquire, Release, Recover, Start, Overrun, Finish, Replay, KeepsBudget
<1>2. QED
  BY <1>1, PTL DEF Spec, BudgetNotRenewed
====
