---- MODULE WorkProjectShipping ----
\* models: packages/hobkin/src/cli/work/ship.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/pairs.mjs, packages/hobkin/src/cli/work/director.mjs
\* words: A project's unshipped changes hold only its own new work. A waiting pick cannot displace work that can start.
EXTENDS Naturals, TLAPS

\* Two active projects, one candidate each, counts of movable gaps saturated at
\* a bar of two. policy folds in today's override. "blocked" includes any row
\* with another wait. A can be a user pick, B urgent or finishing. A global
\* pause stops admission, not inspection. tie is the ordinary rotation.
VARIABLES countA, countB, policy, rowA, rowB, paused, tie,
          seenA, seenB, notice, first, started, pc
input == <<countA, countB, policy, rowA, rowB, paused, tie>>
vars == <<input, seenA, seenB, notice, first, started, pc>>
Choices == {"A", "B", "none"}
Inputs == /\ countA \in 0..2 /\ countB \in 0..2 /\ policy \in BOOLEAN
          /\ rowA \in {"picked", "new", "blocked"}
          /\ rowB \in {"urgent", "new", "blocked"}
          /\ paused \in BOOLEAN /\ tie \in {"A", "B"}
TypeOK == /\ Inputs /\ seenA \in BOOLEAN /\ seenB \in BOOLEAN /\ notice \in BOOLEAN
          /\ first \in Choices /\ started \in Choices
          /\ pc \in {"idle", "planned", "notified", "done"}

\* code: packages/hobkin/src/cli/work/ship.mjs:22
CheckPile == policy /\ countA + countB >= 2
HoldA == CheckPile /\ countA >= 2
HoldB == CheckPile /\ countB >= 2
\* code: packages/hobkin/src/cli/work/plan.mjs:666
ReadyA == rowA # "blocked" /\ ~(HoldA /\ rowA = "new")
ReadyB == rowB # "blocked" /\ ~(HoldB /\ rowB = "new")
\* code: packages/hobkin/src/cli/work/plan.mjs:544
Top == IF ReadyA /\ rowA = "picked" THEN "A"
       ELSE IF ReadyB /\ rowB = "urgent" THEN "B"
       ELSE IF ReadyA /\ ReadyB THEN tie
       ELSE IF ReadyA THEN "A" ELSE IF ReadyB THEN "B" ELSE "none"

Empty == /\ countA = 0 /\ countB = 0 /\ policy = FALSE /\ paused = FALSE /\ tie = "A"
         /\ rowA = "new" /\ rowB = "new" /\ pc = "idle"
         /\ first = "none" /\ started = "none" /\ notice = FALSE
Init == Empty /\ seenA = FALSE /\ seenB = FALSE

\* code: packages/hobkin/src/cli/work/plan.mjs:681
\* words: The plan uses the entire survey and puts runnable rows first, independent of the status cut.
Survey == /\ pc = "idle"
          /\ countA' \in 0..2 /\ countB' \in 0..2 /\ policy' \in BOOLEAN
          /\ rowA' \in {"picked", "new", "blocked"}
          /\ rowB' \in {"urgent", "new", "blocked"}
          /\ paused' \in BOOLEAN /\ tie' \in {"A", "B"}
          /\ first' = Top' /\ pc' = "planned"
          /\ UNCHANGED <<seenA, seenB, notice, started>>
\* code: packages/hobkin/src/cli/work/pairs.mjs:132
\* words: The existing notice fires on a new crossing, not once per plan read.
Watch == /\ pc = "planned" /\ pc' = "notified"
         /\ notice' = ((HoldA /\ ~seenA) \/ (HoldB /\ ~seenB))
         /\ seenA' = HoldA /\ seenB' = HoldB
         /\ UNCHANGED <<input, first, started>>
\* code: packages/hobkin/src/cli/work/plan.mjs:701
\* words: Select the first runnable row unless a plan-wide stop intervenes.
Select == /\ pc = "notified" /\ pc' = "done"
          /\ started' = IF paused THEN "none" ELSE first
          /\ UNCHANGED <<input, first, seenA, seenB, notice>>
\* code: packages/hobkin/src/cli/work/director.mjs:200
\* words: A new tick forgets the old offer, not which projects were already announced.
NewTick == /\ pc = "done" /\ pc' = "idle"
           /\ countA' = 0 /\ countB' = 0 /\ policy' = FALSE /\ paused' = FALSE /\ tie' = "A"
           /\ rowA' = "new" /\ rowB' = "new"
           /\ first' = "none" /\ started' = "none" /\ notice' = FALSE
           /\ UNCHANGED <<seenA, seenB>>
Next == Survey \/ Watch \/ Select \/ NewTick
Spec == Init /\ [][Next]_vars

\* words: A split pile never freezes either project, even at the aggregate threshold.
Scoped == /\ (HoldA <=> policy /\ countA = 2)
          /\ (HoldB <=> policy /\ countB = 2)
          /\ (pc \in {"notified", "done"} => (seenA = HoldA /\ seenB = HoldB))
\* words: A blocked or locally held automatic row cannot hide a ready project. The user's runnable pick beats urgent work.
Order == pc # "idle" =>
         /\ (first = "A" => ReadyA) /\ (first = "B" => ReadyB)
         /\ (first = "none" <=> (~ReadyA /\ ~ReadyB))
         /\ (rowA = "picked" => first = "A")
         /\ (rowB = "urgent" /\ rowA # "picked" => first = "B")
\* words: A pause gates even priority work. No new work on a held project is admitted.
SafeStart == /\ (pc # "done" => started = "none")
             /\ (pc = "done" /\ ~paused => started = first)
             /\ (paused => started = "none")
             /\ (started = "A" => (rowA = "picked" \/ (rowA = "new" /\ (~policy \/ countA < 2))))
             /\ (started = "B" => (rowB = "urgent" \/ (rowB = "new" /\ (~policy \/ countB < 2))))
Inv == TypeOK /\ Scoped /\ Order /\ SafeStart
Crossing == (pc = "planned" /\ pc' = "notified") =>
            (notice' <=> ((seenA' /\ ~seenA) \/ (seenB' /\ ~seenB)))
NotifyOnce == [][Crossing]_vars

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Empty, Inv, TypeOK, Inputs, Choices, Scoped, HoldA, HoldB, CheckPile, Order, SafeStart

LEMMA Preserve == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Survey
  BY <1>1, SMT DEF Survey, Inv, TypeOK, Inputs, Choices, Scoped, HoldA, HoldB, CheckPile, Order, SafeStart, Top, ReadyA, ReadyB
<1>2. CASE Watch
  BY <1>2, SMT DEF Watch, Inv, TypeOK, Inputs, Scoped, HoldA, HoldB, CheckPile, Order, ReadyA, ReadyB, SafeStart, input
<1>3. CASE Select
  BY <1>3, SMT DEF Select, Inv, TypeOK, Inputs, Choices, Scoped, HoldA, HoldB, CheckPile, Order, ReadyA, ReadyB, SafeStart, input
<1>4. CASE NewTick
  BY <1>4, SMT DEF NewTick, Empty, Inv, TypeOK, Inputs, Choices, Scoped, HoldA, HoldB, CheckPile, Order, SafeStart
<1>5. CASE UNCHANGED vars
  BY <1>5 DEF vars, input, Inv, TypeOK, Inputs, Scoped, HoldA, HoldB, CheckPile, Order, ReadyA, ReadyB, SafeStart
<1>6. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next

THEOREM Safe == Spec => []Inv
  BY Initial, Preserve, PTL DEF Spec
THEOREM Announce == Spec => NotifyOnce
<1>1. [Next]_vars => [Crossing]_vars
  BY SMT DEF Next, Survey, Watch, Select, NewTick, Crossing
<1>2. QED
  BY <1>1, PTL DEF Spec, NotifyOnce
====
