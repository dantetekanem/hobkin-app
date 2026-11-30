---- MODULE GoalCommitProtection ----
EXTENDS FiniteSets, TLAPS
\* models: packages/hobkin/src/cli/work/director.mjs
CONSTANT Paths
VARIABLES earlier, changed, mine, theirs, overlap, committed

\* words: The initial changed path snapshot belongs to the user and nothing has been committed by the step.
Init == /\ earlier \in SUBSET Paths /\ changed = earlier
        /\ mine = {} /\ theirs = {} /\ overlap = FALSE /\ committed = {}

\* words: Paths may change and overlapping claims are established independently.
Observe == /\ changed' \in SUBSET Paths /\ mine' \in SUBSET Paths /\ theirs' \in SUBSET Paths
           /\ overlap' \in BOOLEAN /\ UNCHANGED <<earlier, committed>>

\* words: Paths changed earlier are never eligible, and overlapping runs require exclusive claims.
Eligible == IF overlap THEN (changed \ earlier) \cap (mine \ theirs) ELSE changed \ earlier

\* code: packages/hobkin/src/cli/work/director.mjs:986
\* words: Only eligible paths are committed by a step.
Commit == /\ committed' = Eligible /\ UNCHANGED <<earlier, changed, mine, theirs, overlap>>

\* words: Observation and commit are the only modeled actions.
Next == Observe \/ Commit

\* words: No committed path belongs to the earlier user snapshot.
Safety == committed \cap earlier = {}

\* words: The initial snapshot is protected.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety

\* words: Each observation and commit preserves the user's earlier changes.
THEOREM PreserveSafety == Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Observe, Commit, Eligible

\* words: During overlapping claims, no path belonging to another claimant is committed.
THEOREM ExclusiveClaims == Commit /\ overlap => committed' \cap theirs = {}
BY SMT DEF Commit, Eligible
====
