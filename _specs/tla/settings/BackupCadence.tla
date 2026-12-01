---- MODULE BackupCadence ----
EXTENDS Integers, TLAPS
\* models: host/src/backup.ts
VARIABLES age, interval, delay
\* words: Negative one denotes no previous backup; other ages are whole hours.
Ages == {-1, 0, 1, 23, 24, 25}
\* words: The two cadences are one hour and twenty-four hours.
Intervals == {1, 24}
\* words: A recent backup delays the next one until a whole cadence has elapsed.
Delay(a, i) == IF a < 0 \/ a >= i THEN 0 ELSE i - a
\* words: With no backup the next one is due now.
Init == age = -1 /\ interval = 24 /\ delay = 0
\* code: host/src/backup.ts:345
\* words: Observe the last backup age and cadence to calculate the remaining delay.
Observe(a, i) == age' = a /\ interval' = i /\ delay' = Delay(a,i)
\* words: The observations cover both cadence choices and ages before and after the boundary.
Next == \E a \in Ages, i \in Intervals : Observe(a,i)
\* words: Never schedule an immediate backup after a recent copy, nor delay an overdue copy.
Safety == /\ delay >= 0
          /\ (age >= 0 /\ age < interval => delay > 0 /\ age + delay = interval)
          /\ (age < 0 \/ age >= interval => delay = 0)
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety
THEOREM StepSafety == Next => Safety'
BY SMT DEF Next, Observe, Safety, Delay, Ages, Intervals
====
