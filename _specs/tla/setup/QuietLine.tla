---- MODULE QuietLine ----
EXTENDS TLAPS
\* models: ui/src/features/onboarding/story.ts
VARIABLES beat, origin, shown
vars == <<beat, origin, shown>>
Beats == {"hello", "sound"}
\* words: No trouble is displayed initially.
Init == beat = "hello" /\ origin = "none" /\ shown = FALSE
\* words: Observe the current beat and the origin of an optional quiet line.
\* code: ui/src/features/onboarding/story.ts:800
Observe == /\ beat' \in Beats /\ origin' \in Beats \cup {"none"}
           /\ shown' = (beat' = origin')
Next == Observe
Spec == Init /\ [][Next]_vars
\* words: A quiet line is shown exactly at its reported beat.
Safe == /\ beat \in Beats /\ origin \in Beats \cup {"none"}
        /\ shown = (beat = origin)
THEOREM Init => Safe
BY DEF Init, Safe, Beats
THEOREM Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Observe, vars
====
