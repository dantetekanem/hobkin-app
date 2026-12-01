---- MODULE AnnualCalendarIdentity ----
\* models: packages/hobkin/src/cli/annual.mjs
EXTENDS TLC, TLAPS
VARIABLES labels, year
\* words: Two distinct occasion IDs can have either the same or different labels.
Ids == {"a", "b"}
Labels == {"Gift", "Holiday"}
Years == {2026, 2027}
vars == <<labels, year>>
\* words: A calendar key uses the occasion ID and year rather than its label.
Key(id) == <<id, year>>
\* words: Initially both occasions share a label.
Init == labels = [id \in Ids |-> "Gift"] /\ year = 2026
\* code: packages/hobkin/src/cli/annual.mjs:45
\* words: A projected calendar can show either year and either label for each ID.
Observe == labels' \in [Ids -> Labels] /\ year' \in Years
\* words: The projection has two named occasions and a bounded year.
TypeOK == labels \in [Ids -> Labels] /\ year \in Years
\* words: Distinct occasions in the same year have distinct keys even with equal labels.
Distinct == Key("a") # Key("b")
Spec == Init /\ [][Observe]_vars
\* words: The initial projection is well formed.
THEOREM InitialType == Init => TypeOK
BY SMT DEF Init, TypeOK, Ids, Labels, Years
\* words: Every observation remains well formed.
THEOREM StepType == TypeOK /\ Observe => TypeOK'
BY DEF Observe, TypeOK
\* words: The two keys differ independently of label assignment.
THEOREM Identity == Distinct
BY SMT DEF Distinct, Key
====
