---- MODULE BackupRetention ----
EXTENDS Integers, TLAPS
\* models: host/src/backup.ts
VARIABLES count, limit, ordinary, safety
\* words: Rank one is the newest in each class; at most four copies of each are considered.
Ranks == 1..4
\* words: Ordinary retention is always at least one.
Keep(n) == IF n < 1 THEN 1 ELSE n
\* words: Initially no restore copies exist and the ordinary limit is one.
Init == count = 0 /\ limit = 1 /\ ordinary = {1} /\ safety = {}
\* code: host/src/backup.ts:373
\* words: Prune four ordinary copies and up to four restore copies, independently by rank.
Prune(c, l) == count' = c /\ limit' = l /\ ordinary' = {r \in Ranks : r <= Keep(l)} /\ safety' = {r \in Ranks : r <= c /\ r <= 3}
\* words: Consider every bounded restore count and ordinary limit.
Next == \E c \in 0..4, l \in 0..2 : Prune(c,l)
\* words: The newest three existing restore copies survive regardless of ordinary limit, and the ordinary list retains its own quota.
Safety == /\ \A r \in Ranks : (r \in safety) <=> (r <= count /\ r <= 3)
          /\ \A r \in Ranks : (r \in ordinary) <=> r <= Keep(limit)
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, Keep, Ranks
THEOREM StepSafety == Next => Safety'
BY SMT DEF Next, Prune, Safety, Keep, Ranks
====
