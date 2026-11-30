---- MODULE MemorySearch ----
EXTENDS Naturals
\* models: ui/src/features/memory/groups.ts, packages/hobkin/src/cli/memories.mjs
VARIABLES n, d, t, page, recall

\* words: The page sums all matching field weights for one word.
Weight(nm, ds, tx) == (IF nm THEN 3 ELSE 0) + (IF ds THEN 2 ELSE 0) + (IF tx THEN 1 ELSE 0)
\* words: Runtime search uses only the highest matching field weight.
Highest(nm, ds, tx) == IF nm THEN 3 ELSE IF ds THEN 2 ELSE IF tx THEN 1 ELSE 0
\* words: Both searches start with no matches.
Init == n = FALSE /\ d = FALSE /\ t = FALSE /\ page = 0 /\ recall = 0
\* code: ui/src/features/memory/groups.ts:73
\* code: packages/hobkin/src/cli/memories.mjs:1087
\* words: Score one normalized word in both implementations on the same fields.
Search == \E a, b, c \in BOOLEAN :
  /\ n' = a /\ d' = b /\ t' = c
  /\ page' = Weight(a,b,c) /\ recall' = Highest(a,b,c)
\* words: Both scores are positive precisely when the word occurs in some field.
Agreement == /\ (page > 0 <=> n \/ d \/ t)
             /\ (recall > 0 <=> n \/ d \/ t)
THEOREM InitialAgreement == Init => Agreement
BY DEF Init, Agreement
THEOREM SearchAgreement == Search => Agreement'
BY DEF Search, Agreement, Weight, Highest
====
