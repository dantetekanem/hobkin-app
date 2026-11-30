---- MODULE SpecCriterionProjection ----
EXTENDS TLAPS
\* models: shared/review/draft.ts
VARIABLES source, proven, wired

\* words: A non-retired criterion has one of four resolved proof kinds.
Kinds == {"missing", "manual", "test-absent", "test-present"}

\* words: A new projection starts with no proof.
Init == /\ source = "missing"
        /\ proven = FALSE
        /\ wired = FALSE

\* code: shared/review/draft.ts:275
\* words: Reading a criterion marks missing proof unproven and wires only an existing named test.
Read == /\ source' \in Kinds
        /\ proven' = (source' \in {"manual", "test-present"})
        /\ wired' = (source' = "test-present")

\* words: A wire exists exactly for a resolved test; manual proof is not a test wire.
Invariant == /\ source \in Kinds
             /\ wired = (source = "test-present")
             /\ proven = (source \in {"manual", "test-present"})

THEOREM Initialization == Init => Invariant
BY SMT DEF Init, Invariant, Kinds

THEOREM Preservation == Invariant /\ Read => Invariant'
BY SMT DEF Invariant, Read, Kinds
====
