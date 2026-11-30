---- MODULE Packaging ----
\* models: scripts/package/build.ts, scripts/package/release.ts
CONSTANT Chips, Revisions
VARIABLES built, released

\* words: A revision stands for the pair of version and commit.
Records == [chip: Chips, revision: Revisions]

\* words: A release contains at least one verified record and only one revision.
Coherent(r) == r # {} /\ \E v \in Revisions : \A b \in r : b.revision = v

\* words: No build or release has been recorded at startup.
Init == built = {} /\ released = {}

\* code: scripts/package/build.ts:348
\* words: An ad hoc run or a failed verification cannot change the recorded builds.
ProofBuild == UNCHANGED <<built, released>>

\* code: scripts/package/build.ts:358
\* words: A verified notarized build replaces the record for its chip.
RecordBuild ==
    \E b \in Records :
        /\ built' = {old \in built : old.chip # b.chip} \cup {b}
        /\ UNCHANGED released

\* code: scripts/package/release.ts:60
\* words: Only a nonempty set of records from one revision can be gathered.
Gather == /\ Coherent(built) /\ released' = built /\ UNCHANGED built

\* code: scripts/package/release.ts:66
\* words: An incompatible or empty set leaves the previous release alone.
Reject == /\ ~Coherent(built) /\ UNCHANGED <<built, released>>

\* words: A build or gathering attempt is one abstract step.
Next == ProofBuild \/ RecordBuild \/ Gather \/ Reject

\* words: The release snapshot is empty or comes from one revision and contains only verified records.
Safe == built \subseteq Records /\ released \subseteq Records /\ (released = {} \/ Coherent(released))

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe

THEOREM StepSafety == Safe /\ Next => Safe'
<1>1. Safe /\ ProofBuild => Safe' BY DEF Safe, ProofBuild
<1>2. Safe /\ RecordBuild => Safe' BY DEF Safe, RecordBuild
<1>3. Safe /\ Gather => Safe' BY DEF Safe, Gather
<1>4. Safe /\ Reject => Safe' BY DEF Safe, Reject
<1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Next
====
