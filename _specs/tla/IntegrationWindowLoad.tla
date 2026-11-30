---- MODULE IntegrationWindowLoad ----
\* models: ui/src/integration/load-parts.ts, ui/src/integration/registry.ts
VARIABLES outcomes, visible, loaded
vars == <<outcomes, visible, loaded>>
Ids == {"a", "b"}
Results == {"missing", "valid", "broken", "empty"}
\* words: Two folders independently supply a part or fail to supply one.
Init == /\ outcomes \in [Ids -> Results] /\ visible = {} /\ loaded = FALSE
\* words: Only successful default exports enter the window part list.
Valid == {id \in Ids : outcomes[id] = "valid"}
\* code: ui/src/integration/load-parts.ts:14
\* words: A load replaces the visible list with successful parts, independently of failures.
Load == /\ visible' = Valid /\ loaded' = TRUE /\ UNCHANGED outcomes
\* words: Before loading there are no parts; afterwards all and only valid parts are visible.
Safety == /\ outcomes \in [Ids -> Results] /\ loaded \in BOOLEAN
          /\ visible \subseteq Ids
          /\ (~loaded => visible = {})
          /\ (loaded => visible = Valid)
THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety
THEOREM StepSafety == Safety /\ Load => Safety'
BY DEF Safety, Load, Valid
====
