---- MODULE GuideRunDisplay ----
\* models: ui/src/features/project/run-guide.ts
VARIABLES observation, tone

\* words: The normalized read outcomes for a guide's last-run line.
Outcomes == {"reading", "failed", "refused", "never", "worked", "stopped"}

\* words: Only a recorded successful run receives the success tone.
Tone(o) == CASE o = "worked" -> "ok"
             [] o = "stopped" -> "warn"
             [] o = "failed" -> "bad"
             [] OTHER -> "quiet"

\* words: Before the read completes, the line is quiet.
Init == /\ observation = "reading"
        /\ tone = "quiet"

\* code: ui/src/features/project/run-guide.ts:75
\* words: Each new read replaces the displayed outcome and its tone together.
Observe == \E o \in Outcomes: /\ observation' = o
                              /\ tone' = Tone(o)

\* words: The displayed tone agrees with the current observation.
Safe == /\ observation \in Outcomes
        /\ tone = Tone(observation)

\* words: The display may receive another read or remain unchanged.
Spec == Init /\ [][Observe]_<<observation,tone>>

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Outcomes, Tone

THEOREM StepSafety == Safe /\ [Observe]_<<observation,tone>> => Safe'
BY DEF Safe, Observe, Outcomes
====
