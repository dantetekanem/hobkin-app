------------------------- MODULE ModelReviewLevel -------------------------
EXTENDS TLAPS
\* models: packages/change-review/src/floor.ts, packages/change-review/src/pipeline.ts, packages/change-review/src/answer.ts
VARIABLES result, level, critical, refused

\* words: One model or configuration has one checker result and one risk assessment.
vars == <<result, level, critical, refused>>

\* words: Checker outcomes distinguish successful, broken, missing and incomplete checks.
Results == {"holds", "violated", "unchecked", "error"}

\* words: Only a successful check makes a specification safe.
Floor(r) == IF r = "holds" THEN "safe" ELSE "mid"

\* words: Start with no checker evidence.
Init == /\ result = "unchecked"
        /\ level = Floor(result)
        /\ critical = FALSE
        /\ refused = FALSE

\* words: A new review at a head assigns the floor from its checker evidence.
\* code: packages/change-review/src/floor.ts:35
Check == /\ result' \in Results
         /\ level' = Floor(result')
         /\ critical' = FALSE
         /\ refused' = FALSE

\* words: A reviewer request for high or critical cannot change the assessment.
\* code: packages/change-review/src/pipeline.ts:928
RejectHigh == /\ refused' = TRUE
              /\ UNCHANGED <<result, level, critical>>

\* words: A model may be reviewed again or have a forbidden assessment refused.
Next == Check \/ RejectHigh

\* words: Model files never run in production and are never high or critical.
Safety == /\ level \in {"safe", "mid"}
          /\ ~critical
          /\ result \in Results
          /\ (result # "holds" => level = "mid")

\* words: Start at the initial floor and follow assessments.
Spec == Init /\ [][Next]_vars

THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, Floor, Results

THEOREM PreserveSafety == Safety /\ [Next]_vars => Safety'
BY SMT DEF Safety, Next, Check, RejectHigh, Floor, Results, vars
=============================================================================
