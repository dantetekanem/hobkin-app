---- MODULE NewProjectRepository ----
EXTENDS TLAPS
\* models: packages/hobkin/src/cli/work/tree.mjs, packages/hobkin/src/cli/work/controls.mjs
VARIABLES origin, repository, firstCommit, taken

\* words: The folder may initially have its own repository or none.
Init == /\ origin \in BOOLEAN /\ repository = origin /\ firstCommit = FALSE /\ taken = FALSE

\* code: packages/hobkin/src/cli/work/controls.mjs:231
\* words: An accepted add preserves an existing repository or creates a repository with a first commit.
Accept == /\ ~taken /\ repository' = TRUE /\ firstCommit' = ~origin /\ taken' = TRUE
          /\ UNCHANGED origin

\* code: packages/hobkin/src/cli/work/tree.mjs:67
\* words: A failed initialization or refused add leaves the initial repository and project state alone.
Refuse == /\ ~taken /\ UNCHANGED <<origin, repository, firstCommit, taken>>

\* words: A taken folder is kept without another initialization.
Keep == /\ taken /\ UNCHANGED <<origin, repository, firstCommit, taken>>

\* words: The abstract add either succeeds, refuses or keeps a taken folder unchanged.
Next == Accept \/ Refuse \/ Keep

\* words: A taken project has a repository, new first commits exist only for newly taken folders without one, and refused attempts leave the initial state.
Safety == /\ (taken => repository /\ firstCommit = ~origin)
          /\ (~taken => repository = origin /\ ~firstCommit)

\* words: Initial folders satisfy the repository conditions.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety

\* words: Success, refusal and subsequent attempts preserve these conditions.
THEOREM PreserveSafety == Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Accept, Refuse, Keep

\* words: An already existing repository never receives an initial commit from add.
THEOREM ExistingUnchanged == origin /\ Accept => ~firstCommit'
BY SMT DEF Accept
====
