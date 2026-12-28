---- MODULE Packaging ----
\* models: scripts/package/build.ts, scripts/package/release.ts, scripts/package/feed.ts
CONSTANT Chips, Revisions, Active
\* last distinguishes rejected and local attempts; no guard reads it.
VARIABLES built, released, last

\* words: A revision stands for the pair of version and commit.
Records == [chip: Chips, revision: Revisions]
Enabled == {b \in Records : b.chip \in Active}
Selected == built \cap Enabled

\* words: A release contains at least one verified record and only one revision.
Coherent(r) == r # {} /\ \E v \in Revisions : \A b \in r : b.revision = v

\* words: Old receipts can exist for disabled chips before a new release.
Init == /\ built \in SUBSET (Records \ Enabled)
        /\ released = {}
        /\ last = "start"

\* code: scripts/package/build.ts:427
\* words: An ad hoc run or a failed verification cannot change the recorded builds.
ProofBuild == last' = "local" /\ UNCHANGED <<built, released>>

\* code: scripts/package/build.ts:438
\* words: A verified notarized build replaces the record for its chip.
RecordBuild ==
    \E b \in Enabled :
        /\ last' = "built"
        /\ built' = {old \in built : old.chip # b.chip} \cup {b}
        /\ UNCHANGED released

\* code: scripts/package/release.ts:54
\* words: Only a nonempty set of records from one revision can be gathered.
Gather == /\ Coherent(Selected)
          /\ released' = Selected
          /\ last' = "gathered"
          /\ UNCHANGED built

\* code: scripts/package/release.ts:63
\* words: An incompatible or empty set leaves the previous release alone.
Reject == /\ ~Coherent(Selected) /\ last' = "rejected" /\ UNCHANGED <<built, released>>

\* words: A build or gathering attempt is one abstract step.
Next == ProofBuild \/ RecordBuild \/ Gather \/ Reject

\* words: The release snapshot is empty or comes from one revision and contains only verified records.
Safe == built \subseteq Records /\ released \subseteq Enabled /\ (released = {} \/ Coherent(released))

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Enabled

THEOREM StepSafety == Safe /\ Next => Safe'
<1>1. Safe /\ ProofBuild => Safe' BY DEF Safe, ProofBuild
<1>2. Safe /\ RecordBuild => Safe' BY DEF Safe, RecordBuild, Enabled
<1>3. Safe /\ Gather => Safe' BY DEF Safe, Gather, Selected
<1>4. Safe /\ Reject => Safe' BY DEF Safe, Reject
<1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Next
====
