---- MODULE SpecCriterionProjection ----
EXTENDS TLAPS
\* models: shared/review/draft.ts, shared/review/complete.ts, shared/review/validate.ts
VARIABLES source, proven, wired, suggested

\* words: A non-retired criterion has one of four resolved proof kinds.
Kinds == {"missing", "manual", "test-absent", "test-present"}

\* words: A new projection starts with no proof.
Init == /\ source = "missing"
        /\ proven = FALSE
        /\ wired = FALSE
        /\ suggested = FALSE

\* code: shared/review/draft.ts:275
\* words: Reading a criterion marks missing proof unproven and wires only an existing named test.
Read == /\ source' \in Kinds
        /\ proven' = (source' \in {"manual", "test-present"})
        /\ wired' = (source' = "test-present")
        /\ suggested' = FALSE

\* code: shared/review/complete.ts:130
\* words: Completion may add a separate model-suggested wire to an existing test, but cannot change host provenance or the criterion status.
Suggest == /\ suggested' = TRUE
           /\ UNCHANGED <<source, proven, wired>>

\* code: shared/review/complete.ts:130
\* words: Completion may leave the projection unchanged when an attempted wire is rejected or already exists.
Reject == UNCHANGED <<source, proven, wired, suggested>>

\* words: The review alternates passive host projection and completion observations.
Next == Read \/ Suggest \/ Reject

\* words: A host-certified wire exists exactly for a resolved named test; suggestions never change that evidence.
Invariant == /\ source \in Kinds
             /\ wired = (source = "test-present")
             /\ proven = (source \in {"manual", "test-present"})
             /\ suggested \in BOOLEAN

THEOREM Initialization == Init => Invariant
BY SMT DEF Init, Invariant, Kinds

THEOREM Preservation == Invariant /\ Read => Invariant'
BY SMT DEF Invariant, Read, Kinds

THEOREM CompletionPreservation == Invariant /\ (Suggest \/ Reject) => Invariant'
BY SMT DEF Invariant, Suggest, Reject, Kinds
====
