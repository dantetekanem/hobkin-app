---- MODULE ReviewRowState ----
EXTENDS TLAPS
\* models: ui/src/features/work/ai-reviews.ts, ui/src/features/work/review-list.ts
VARIABLES observation, display
\* words: A row has one normalized host observation and one display state.
vars == <<observation, display>>
\* words: Normalize host facts in precedence order; unknown rows are excluded.
Observations == {"running", "queuedPhase", "preparing", "waiting", "failed", "ready", "absent"}
\* words: Only active reviews display Reviewing; waiting reviews display Waits its turn.
Label(o) == CASE o \in {"running", "preparing"} -> "reviewing"
              [] o \in {"queuedPhase", "waiting"} -> "waits"
              [] OTHER -> o
\* words: Initially no review is visible.
Init == /\ observation = "absent"
        /\ display = Label(observation)
\* words: A new host snapshot replaces the row's display state.
\* code: ui/src/features/work/ai-reviews.ts:91
\* code: ui/src/features/work/review-list.ts:13
Observe == /\ observation' \in Observations
           /\ display' = Label(observation')
\* words: Every snapshot preserves truthful state labels.
Safety == /\ observation \in Observations
          /\ (display = "reviewing" <=> observation \in {"running", "preparing"})
          /\ (display = "waits" <=> observation \in {"queuedPhase", "waiting"})
          /\ (observation \in {"failed", "ready", "absent"} => display = observation)
\* words: Observe successive host snapshots, allowing unchanged snapshots.
Spec == Init /\ [][Observe]_vars
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, Label, Observations
THEOREM PreserveSafety == Safety /\ [Observe]_vars => Safety'
BY SMT DEF Safety, Observe, Label, Observations, vars
====
