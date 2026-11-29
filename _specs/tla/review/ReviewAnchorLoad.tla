---------------- MODULE ReviewAnchorLoad ----------------
EXTENDS TLAPS
\* models: shared/review/validate.ts
VARIABLES observation, result
\* words: Abstract the validator and all anchor comparisons to four mutually exclusive outcomes.
Observations == {"match", "different", "missing", "invalid"}
\* words: Only a structurally valid review with matching anchors can open.
Expected(o) == IF o = "match" THEN "opened" ELSE "refused"
\* words: Inputs and the latest load result are the state.
vars == <<observation, result>>
\* words: Before any attempt there is no result.
Init == /\ observation = "match"
        /\ result = "idle"
\* words: Each load checks a fresh observation and returns its decision atomically.
\* code: shared/review/validate.ts:304
Load == /\ observation' \in Observations
        /\ result' = Expected(observation')
\* words: Any returned decision agrees with the observed validation outcome.
Safe == /\ observation \in Observations
        /\ result \in {"idle", Expected(observation)}
\* words: Repeated loads and idle steps are permitted.
Spec == Init /\ [][Load]_vars
THEOREM InitialSafety == Init => Safe
BY SMT DEF Init, Safe, Observations, Expected
THEOREM LoadSafety == Safe /\ [Load]_vars => Safe'
BY SMT DEF Safe, Load, vars, Observations, Expected
=======================================================
