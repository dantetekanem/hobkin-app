---- MODULE MemoryPageCounts ----
\* models: ui/src/features/memory/groups.ts
EXTENDS FiniteSets, Naturals
CONSTANT Memories
VARIABLES past, unkept, current, pastCount, unkeptCount

\* words: No entries are past or unconfirmed when initially displayed.
Init == /\ past = {} /\ unkept = {}
        /\ current = Cardinality(Memories \ past)
        /\ pastCount = Cardinality(past) /\ unkeptCount = Cardinality(unkept)

\* code: ui/src/features/memory/groups.ts:111
\* words: Count past entries separately and count unconfirmed entries independently of age.
Count == \E p, u \in SUBSET Memories :
  /\ past' = p /\ unkept' = u
  /\ current' = Cardinality(Memories \ p)
  /\ pastCount' = Cardinality(p)
  /\ unkeptCount' = Cardinality(u)

\* words: Current and past totals partition the collection; unconfirmed entries have their own total.
Consistent == /\ current = Cardinality(Memories \ past)
              /\ pastCount = Cardinality(past)
              /\ unkeptCount = Cardinality(unkept)

THEOREM InitialCounts == Init => Consistent
BY DEF Init, Consistent

THEOREM CountConsistent == Count => Consistent'
BY DEF Count, Consistent
====
