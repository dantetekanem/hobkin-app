---- MODULE WorkOfferTick ----
\* models: packages/hobkin/src/cli/application.mjs, packages/hobkin/src/cli/work/land-offer.mjs, packages/hobkin/src/cli/work/reads.mjs
\* words: A Work tick keeps only a hint during its waits. A suggestion must qualify again before it is filed.
EXTENDS TLAPS
VARIABLES phase, candidate, blocked, quiet, effect, hint
vars == <<phase, candidate, blocked, quiet, effect, hint>>

\* candidate means at least one offerable branch, including learning being on. blocked means all such
\* branches are held or already asked about. quiet abstracts the two hours since a successful filing.
\* hint abstracts the earliest unasked row: no row, a future hold, or already due. Only the time crosses
\* idle ticks. The hint can be stale in either direction. effect records just the most recent step.
Init == /\ phase = "idle" /\ effect = "none" /\ hint = "never"
        /\ candidate \in BOOLEAN /\ blocked \in BOOLEAN /\ quiet \in BOOLEAN

\* words: A fresh read cannot trigger a second evaluation for held or already asked rows.
\* code: packages/hobkin/src/cli/work/land-offer.mjs:125
Sample == /\ phase = "idle"
          /\ hint' \in (IF ~candidate THEN {"never"} ELSE IF blocked THEN {"never", "later"} ELSE {"due"})
          /\ phase' = IF hint' = "due" THEN "maybe" ELSE "empty"
          /\ effect' = "sample" /\ UNCHANGED <<candidate, blocked, quiet>>

\* words: An unchanged idle tick compares its clock to the saved time. An old hint is never authority to file.
\* code: packages/hobkin/src/cli/application.mjs:2049
Reuse == /\ phase = "idle" /\ phase' = IF hint = "due" THEN "maybe" ELSE "empty"
         /\ effect' = "reuse" /\ UNCHANGED <<candidate, blocked, quiet, hint>>

\* words: Time can pass the saved deadline without a new dashboard read. Live eligibility can change independently.
\* code: packages/hobkin/src/cli/work/idle-refresh.mjs:51
HoldEnds == /\ hint = "later" /\ hint' = "due" /\ effect' = "none"
            /\ UNCHANGED <<phase, candidate, blocked, quiet>>

\* words: Branches, settings or decisions can change while the runner awaits other work.
\* code: packages/hobkin/src/cli/application.mjs:573
Change == /\ candidate' \in BOOLEAN /\ blocked' \in BOOLEAN
          /\ effect' = "none" /\ UNCHANGED <<phase, quiet, hint>>

\* words: Crossing the two-hour boundary permits another suggestion without a screen change.
\* code: packages/hobkin/src/cli/work/land-offer.mjs:200
Expire == /\ quiet /\ quiet' = FALSE /\ effect' = "none"
          /\ UNCHANGED <<phase, candidate, blocked, hint>>

\* Synchronous from the quiet check to the filing callback. No saved branch or grade is used here.
Attempt(requested) ==
  /\ effect' = IF ~requested \/ quiet THEN "skip"
               ELSE IF candidate /\ ~blocked THEN "file" ELSE "decline"
  /\ quiet' = (quiet \/ effect' = "file")
  /\ UNCHANGED <<candidate, blocked, hint>>

\* words: Empty ticks skip the second evaluation; a positive hint still goes through the live guards.
\* code: packages/hobkin/src/cli/application.mjs:592
Finish == /\ phase # "idle" /\ phase' = "idle" /\ Attempt(phase = "maybe")

\* words: Draft completion may try immediately even during a tick, but cannot bypass the quiet period.
\* code: packages/hobkin/src/cli/application.mjs:628
Draft == /\ Attempt(TRUE) /\ UNCHANGED phase

Next == Sample \/ Reuse \/ HoldEnds \/ Change \/ Expire \/ Finish \/ Draft
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"idle", "empty", "maybe"} /\ hint \in {"never", "later", "due"}
          /\ effect \in {"none", "sample", "reuse", "skip", "file", "decline"}
          /\ candidate \in BOOLEAN /\ blocked \in BOOLEAN /\ quiet \in BOOLEAN
\* words: Filing needs a currently eligible branch and starts quiet. A failed lookup never starts quiet.
Current == /\ (effect = "sample" => (phase = "maybe") = (candidate /\ ~blocked))
           /\ (effect = "reuse" => (phase = "maybe") = (hint = "due"))
           /\ (effect = "file" => candidate /\ ~blocked /\ quiet)
           /\ (effect = "decline" => ~quiet /\ (~candidate \/ blocked))
Inv == TypeOK /\ Current
\* words: No repeated evaluation in quiet, and an empty tick cannot initiate an evaluation or a filing.
Gate == /\ (quiet => effect' \notin {"file", "decline"})
        /\ (phase = "empty" /\ phase' = "idle" => effect' = "skip")
NoExtraLook == [][Gate]_vars

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Current
LEMMA Preserve == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Sample \/ Reuse \/ HoldEnds
  BY <1>1, SMT DEF Sample, Reuse, HoldEnds, Inv, TypeOK, Current
<1>2. CASE Change
  BY <1>2, SMT DEF Change, Inv, TypeOK, Current
<1>3. CASE Expire
  BY <1>3, SMT DEF Expire, Inv, TypeOK, Current
<1>4. CASE Finish
  BY <1>4, SMT DEF Finish, Attempt, Inv, TypeOK, Current
<1>5. CASE Draft
  BY <1>5, SMT DEF Draft, Attempt, Inv, TypeOK, Current
<1>6. CASE UNCHANGED vars
  BY <1>6 DEF vars, Inv, TypeOK, Current
<1>7. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next
THEOREM AlwaysSafe == Spec => []Inv
  BY Initial, Preserve, PTL DEF Spec
THEOREM SkipsUnneededChecks == Spec => NoExtraLook
<1>1. [Next]_vars => [Gate]_vars
  BY SMT DEF Next, Sample, Reuse, HoldEnds, Change, Expire, Finish, Draft, Attempt, Gate, vars
<1>2. QED
  BY <1>1, PTL DEF Spec, NoExtraLook
====
