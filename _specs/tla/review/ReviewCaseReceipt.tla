---- MODULE ReviewCaseReceipt ----
\* models: packages/change-review/src/node-tests.ts, ui/src/features/review/story/node-tests.ts
EXTENDS TLAPS
VARIABLES relation, receipt, group, localPass, localFail, filePass, published
vars == <<relation, receipt, group, localPass, localFail, filePass, published>>
R == INSTANCE ReviewTestRelation
\* words: One named nonremoved case has independent file and local observations.
Init == R!Init /\ relation # "removed" /\ receipt = "not-run"
        /\ localPass \in BOOLEAN /\ localFail \in BOOLEAN /\ filePass \in BOOLEAN /\ published = FALSE
\* words: A local failure wins, then a local pass, otherwise no run is established for this case.
Expected == IF localFail THEN "failed" ELSE IF localPass THEN "passed" ELSE "not-run"
\* code: packages/change-review/src/node-tests.ts:246
\* words: Publish the named case result independently of aggregate file success.
Publish == ~published /\ receipt' = Expected /\ published' = TRUE
           /\ UNCHANGED <<relation, group, localPass, localFail, filePass>>
\* code: ui/src/features/review/story/node-tests.ts:62
\* words: Group a published result without changing its evidence.
Display == published /\ R!Next /\ UNCHANGED <<localPass, localFail, filePass, published>>
Next == Publish \/ Display
\* words: The display grouping is valid and a published case receipt always agrees with its local evidence.
Safe == R!Safe /\ relation # "removed"
        /\ localPass \in BOOLEAN /\ localFail \in BOOLEAN /\ filePass \in BOOLEAN /\ published \in BOOLEAN
        /\ (published => receipt = Expected)
        /\ (~published => group = "pending" /\ receipt = "not-run")
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Safe
BY R!Initial, SMT DEF Init, Safe, R!Init, R!Safe, Expected
THEOREM PublishPreserves == Safe /\ Publish => Safe'
BY SMT DEF Safe, Publish, Expected, R!Safe
THEOREM DisplayPreserves == Safe /\ Display => Safe'
BY R!Preservation, SMT DEF Safe, Display, Expected
THEOREM Preservation == Safe /\ Next => Safe'
BY PublishPreserves, DisplayPreserves DEF Next
====
