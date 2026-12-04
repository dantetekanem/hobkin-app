---- MODULE GoalCardDisplay ----
EXTENDS Naturals, TLAPS
\* models: ui/src/features/project/goals.ts
VARIABLES total, finished, linked, present, busy
vars == <<total, finished, linked, present, busy>>
\* words: No tasks or conversation have been observed yet.
Init == /\ total = 0 /\ finished = 0
        /\ linked = FALSE /\ present = FALSE /\ busy = FALSE
\* code: ui/src/features/project/goals.ts:55
\* words: Observe bounded task counts and conversation availability; this does not run or schedule anything.
Observe == /\ total' \in 0..2
           /\ finished' \in 0..total'
           /\ linked' \in BOOLEAN /\ present' \in BOOLEAN /\ busy' \in BOOLEAN
Next == Observe
\* words: Progress is absent without tasks; otherwise retain numerator and denominator of the displayed fraction.
Progress == IF total = 0 THEN "none" ELSE <<finished, total>>
\* words: Conversation status is absent without a link, ended without a matching planner, or reflects the observed planner.
Talk == IF ~linked THEN "none" ELSE IF ~present THEN "ended" ELSE IF busy THEN "working" ELSE "your-turn"
\* words: Valid observations never show progress without tasks or a live conversation without a matching link.
Safe == /\ total \in 0..2 /\ finished \in 0..total
        /\ linked \in BOOLEAN /\ present \in BOOLEAN /\ busy \in BOOLEAN
        /\ (total = 0 => Progress = "none")
        /\ (~linked => Talk = "none")
        /\ (linked /\ ~present => Talk = "ended")
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Progress, Talk
THEOREM PreserveSafety == Safe /\ Next => Safe'
BY DEF Safe, Next, Observe, Progress, Talk
====
