---- MODULE GitHubProjectFilter ----
EXTENDS TLAPS
\* models: integrations/github/window/project-filter.ts
VARIABLES selected, visible
Rows == {"r1", "r2", "r3"}
All == "all"
Repo == [r \in Rows |-> IF r = "r3" THEN "elsewhere" ELSE "api"]

\* words: A row is included exactly when All or its normalized repository is selected.
Projection(tab) == {r \in Rows : tab = All \/ Repo[r] = tab}

\* words: The first visit shows every row.
Init == /\ selected = All /\ visible = Rows

\* code: integrations/github/window/project-filter.ts:68
\* words: Selecting a tab projects the source rows without changing them.
Select == /\ selected' \in {All} \cup {Repo[r] : r \in Rows}
          /\ visible' = Projection(selected')

\* words: Every displayed row belongs to the chosen repository, and every matching row is displayed.
Inv == visible = Projection(selected)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Projection

THEOREM Preservation == Inv /\ Select => Inv'
BY SMT DEF Inv, Select, Projection
====
