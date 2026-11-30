---- MODULE LudicrousPathDisplay ----
\* models: ui/src/features/work/ludicrous-page.ts
VARIABLE observation
\* words: These are display observations, not instructions to run or restart agents.
Observations == {"none", "planning", "plan-ready", "building", "waiting", "compile-stop", "compile-done", "stopped-unplanned", "stopped-planned", "done"}
\* words: The page initially shows the idea.
Init == observation = "none"
\* code: ui/src/features/work/ludicrous-page.ts:84
\* words: The display may receive any normalized observation independently of earlier readings.
Observe == observation' \in Observations
Next == Observe
\* words: Waiting and stopped are detours, not completed main-line steps.
At == CASE observation \in {"none", "stopped-unplanned"} -> "idea"
        [] observation = "planning" -> "planning"
        [] observation = "plan-ready" -> "plan"
        [] observation = "building" -> "building"
        [] observation = "waiting" -> "waiting"
        [] observation \in {"compile-stop", "stopped-planned"} -> "stopped"
        [] OTHER -> "done"
\* words: The completed prefix never includes the displayed step or a detour.
Passed == CASE At = "idea" -> {}
            [] At = "planning" -> {"idea"}
            [] At = "plan" -> {"idea", "planning"}
            [] At = "done" -> {"idea", "planning", "plan", "building"}
            [] OTHER -> {"idea", "planning", "plan"}
\* words: The displayed path excludes detours and the current step from its completed prefix.
Invariant == /\ observation \in Observations
             /\ At \notin Passed
             /\ Passed \cap {"waiting", "stopped"} = {}
             /\ ("building" \in Passed => At = "done")
THEOREM InitialSafety == Init => Invariant
BY DEF Init, Invariant, At, Passed, Observations
THEOREM StepSafety == Invariant /\ Next => Invariant'
BY DEF Invariant, Next, Observe, At, Passed, Observations
====
