---- MODULE ReviewOriginChoice ----
\* models: packages/change-review/src/origins.ts
EXTENDS Naturals, TLAPS
VARIABLES candidates, production, tests, result, kept
vars == <<candidates, production, tests, result, kept>>
\* words: A bounded scan reports up to four distinct origins and whether production or test callers were found.
Init == candidates \in 0..4 /\ production \in BOOLEAN /\ tests \in BOOLEAN /\ result = "pending" /\ kept = 0
\* code: packages/change-review/src/origins.ts:207
\* words: Found origins take precedence over caller classifications.
Found == result = "pending" /\ candidates > 0 /\ result' = "origins" /\ kept' = (IF candidates > 3 THEN 3 ELSE candidates) /\ UNCHANGED <<candidates, production, tests>>
\* code: packages/change-review/src/origins.ts:211
\* words: Only tests is reported when no production caller or origin was found and tests were found.
OnlyTests == result = "pending" /\ candidates = 0 /\ ~production /\ tests /\ result' = "only-tests" /\ UNCHANGED <<candidates, production, tests, kept>>
\* code: packages/change-review/src/origins.ts:212
\* words: Other scanned cases report no origin found, not proof that no caller exists.
NoneFound == result = "pending" /\ candidates = 0 /\ (production \/ ~tests) /\ result' = "none" /\ UNCHANGED <<candidates, production, tests, kept>>
\* code: packages/change-review/src/origins.ts:207
\* words: The resulting classification is retained.
Finish == result # "pending" /\ UNCHANGED vars
\* words: These are the scan classification transitions.
Next == Found \/ OnlyTests \/ NoneFound \/ Finish
\* words: The retained count and classification agree with the evidence.
Safe == /\ candidates \in 0..4 /\ production \in BOOLEAN /\ tests \in BOOLEAN
        /\ result \in {"pending", "origins", "only-tests", "none"}
        /\ kept \in 0..3
        /\ (result = "origins" => candidates > 0 /\ kept = (IF candidates > 3 THEN 3 ELSE candidates))
        /\ (result = "only-tests" => candidates = 0 /\ ~production /\ tests)
        /\ (result = "none" => candidates = 0 /\ (production \/ ~tests))
        /\ (result # "origins" => kept = 0)
\* words: The scan selects a classification once.
Spec == Init /\ [][Next]_vars
\* words: Initial evidence is safe before classification.
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe
\* words: Every classification preserves evidence and the origin cap.
THEOREM Preservation == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Found, OnlyTests, NoneFound, Finish, vars
====
