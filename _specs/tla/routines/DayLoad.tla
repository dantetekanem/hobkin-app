---- MODULE DayLoad ----
EXTENDS Integers, TLAPS
\* models: packages/hobkin/src/cli/day.mjs
VARIABLE observation
\* words: Integer minute samples around both capacity thresholds.
Inputs == [workDay : BOOLEAN, meeting : {0, 180}, committed : {0, 12, 203, 204}, waiting : {0, 24}]
\* words: A work day holds 480 minutes and a day off defaults to 240.
Capacity(i) == IF i.workDay THEN 480 ELSE 240
\* words: The load adds the three nonnegative minute counts.
Load(i) == i.meeting + i.committed + i.waiting
\* words: At four fifths of capacity the day is full.
Full(i) == 5 * Load(i) >= 4 * Capacity(i)
\* words: The observation records the calculated load and classification.
Result(i) == [input |-> i, capacity |-> Capacity(i), total |-> Load(i), full |-> Full(i)]
\* words: The observed classification agrees with the two integer thresholds.
Safe == observation.full <=> observation.total >= (IF observation.input.workDay THEN 384 ELSE 192)
\* words: Initially a work day has zero load.
Init == observation = Result([workDay |-> TRUE, meeting |-> 0, committed |-> 0, waiting |-> 0])
\* code: packages/hobkin/src/cli/day.mjs:100
\* words: Calculate a new observation from normalized minute inputs.
Observe == \E i \in Inputs : observation' = Result(i)
\* words: A calculation can be repeated independently.
Next == Observe
Spec == Init /\ [][Next]_observation
THEOREM InitialSafety == Init => Safe
BY SMT DEF Init, Safe, Result, Capacity, Load, Full
THEOREM StepSafety == Safe /\ Next => Safe'
<1>1. ASSUME NEW i \in Inputs, observation' = Result(i)
      PROVE Safe'
  <2>1. i.meeting \in Int /\ i.committed \in Int /\ i.waiting \in Int
    BY SMT DEF Inputs
  <2>2. (Result(i).full <=> Result(i).total >= (IF i.workDay THEN 384 ELSE 192))
    BY SMT, <2>1 DEF Result, Full, Capacity, Load
  <2>3. QED BY SMT, <2>2, <1>1 DEF Safe, Result
<1>2. QED BY <1>1 DEF Next, Observe
====
