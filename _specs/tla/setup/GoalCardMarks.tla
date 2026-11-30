---- MODULE GoalCardMarks ----
\* models: ui/src/features/onboarding/cards.ts
EXTENDS Naturals, FiniteSets, TLAPS
VARIABLES kept, dropped
vars == <<kept, dropped>>
Cards == 1..6
\* words: No card is marked initially.
Init == kept = {} /\ dropped = {}
\* code: ui/src/features/onboarding/cards.ts:123
\* words: Keep toggles a kept card off, otherwise adds it if capacity permits.
Keep(c) == /\ c \in Cards
           /\ kept' = IF c \in kept THEN kept \ {c}
                       ELSE IF kept \cup {c} # Cards THEN kept \cup {c} ELSE kept
           /\ dropped' = IF c \in kept \/ kept \cup {c} # Cards THEN dropped \ {c} ELSE dropped
\* code: ui/src/features/onboarding/cards.ts:130
\* words: Drop toggles the dropped mark and removes any kept mark.
Drop(c) == /\ c \in Cards
           /\ kept' = kept \ {c}
           /\ dropped' = IF c \in dropped THEN dropped \ {c} ELSE dropped \cup {c}
\* words: Any offered card may be kept or dropped.
Next == \E c \in Cards: Keep(c) \/ Drop(c)
\* words: No card can be both kept and dropped.
Exclusive == kept \cap dropped = {}
\* words: At most five cards may be kept.
Capacity == kept # Cards
CountBound == Cardinality(kept) <= 5
\* words: The initial marks are exclusive.
THEOREM InitialExclusive == Init => Exclusive
BY DEF Init, Exclusive
\* words: Each marking transition preserves exclusivity.
THEOREM MarksExclusive == Exclusive /\ Next => Exclusive'
BY SMT DEF Exclusive, Next, Keep, Drop
\* words: The initial count is within capacity.
THEOREM InitialCapacity == Init => Capacity
BY SMT DEF Init, Capacity, Cards
\* words: Every transition preserves capacity in the six-card universe.
THEOREM MarksCapacity == Capacity /\ Next /\ kept \subseteq Cards => Capacity'
BY SMT DEF Next, Keep, Drop, Capacity
\* words: The bounded marking machine starts empty.
Spec == Init /\ [][Next]_vars
====
