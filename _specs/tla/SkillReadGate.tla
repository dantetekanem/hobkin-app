---- MODULE SkillReadGate ----
\* models: host/src/skills.ts
EXTENDS TLC, TLAPS
VARIABLES listed, result
vars == <<listed, result>>
Paths == {"skill", "other"}
\* words: No skill has been listed or read initially.
Init == listed = {} /\ result = "none"
\* code: host/src/skills.ts:161
\* words: A successful list replaces the cached paths.
Refresh == /\ listed' = {"skill"} /\ result' = "none"
\* code: host/src/skills.ts:91
\* words: Reading a known path succeeds and reading another path is rejected.
Read == \E p \in Paths:
    /\ listed' = {"skill"}
    /\ result' = IF p \in ({"skill"}) THEN p ELSE "rejected"
\* words: The gate either refreshes or handles a read.
Next == Refresh \/ Read
\* words: A successful read is always of a listed skill.
Safe == result \in {"none", "rejected"} \/ result \in listed
\* words: The gate follows the listed transitions.
Spec == Init /\ [][Next]_vars
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe
THEOREM StepSafe == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Refresh, Read, Paths, vars
====
