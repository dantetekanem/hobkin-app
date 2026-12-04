---- MODULE NewProjectStatus ----
EXTENDS FiniteSets, TLAPS
\* models: packages/hobkin/src/cli/work/commands.mjs, host/src/work.ts
CONSTANT Steps
VARIABLES kind, finished, shownKind, shownDone

\* words: A read-only snapshot initially describes a code or goal record and any set of finished steps.
Init == /\ kind \in {"code", "goal"} /\ finished \in SUBSET Steps
        /\ shownKind = "none" /\ shownDone = "none"

\* code: packages/hobkin/src/cli/work/commands.mjs:247
\* words: The status read sends the goal kind and finished count only for a goal.
Read == /\ shownKind' = IF kind = "goal" THEN "goal" ELSE "none"
        /\ shownDone' = IF kind = "goal" THEN Cardinality(finished) ELSE "none"
        /\ UNCHANGED <<kind, finished>>

\* words: Only the status read is modeled; it does not mutate the source record.
Next == Read

\* words: Code records never present a goal count and goal records show the count of finished steps after observation.
Safety == /\ (shownKind = "none" => shownDone = "none")
          /\ (shownKind = "goal" => kind = "goal" /\ shownDone = Cardinality(finished))

\* words: The unobserved record is safe.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety

\* words: A valid kind's status read preserves the projection invariant.
THEOREM PreserveSafety == kind \in {"code", "goal"} /\ Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Read

\* words: Status observation never changes the source record.
THEOREM ReadOnly == Read => kind' = kind /\ finished' = finished
BY SMT DEF Read
====
