---- MODULE GitHubProjectFilter ----
EXTENDS TLAPS
\* models: integrations/github/window/project-filter.ts
VARIABLES selected, visible, wanted, available
Rows == {"r1", "r2", "r3"}
All == "all"
Repo == [r \in Rows |-> IF r = "r3" THEN "elsewhere" ELSE "api"]

\* words: A row is included exactly when All or its normalized repository is selected.
Projection(tab) == {r \in Rows : tab = All \/ Repo[r] = tab}

Projects == {"api", "elsewhere", "quiet"}

\* words: All is shown only when at least one eligible project exists; empty projects still have a tab.
Tabs(a) == IF a = {} THEN {} ELSE {All} \cup a

\* words: A remembered project that is unavailable falls back to All.
Effective(w, a) == IF w \in a THEN w ELSE All

\* words: The first visit shows every row.
Init == /\ selected = All /\ visible = Rows
        /\ wanted = All /\ available = Projects

\* code: integrations/github/window/project-filter.ts:68
\* words: Selecting a tab projects the source rows without changing them.
Select == /\ wanted' \in {All} \cup available
          /\ UNCHANGED available
          /\ selected' = Effective(wanted', available')
          /\ visible' = Projection(selected')

\* code: integrations/github/window/project-filter.ts:57
\* words: Changing project availability recomputes the visible tab without modifying the remembered choice.
Availability == /\ available' \in SUBSET Projects
                /\ UNCHANGED wanted
                /\ selected' = Effective(wanted', available')
                /\ visible' = Projection(selected')

Next == Select \/ Availability

\* words: Every displayed row belongs to the effective tab, which falls back to All when unavailable.
Inv == /\ available \subseteq Projects
       /\ wanted \in {All} \cup Projects
       /\ selected = Effective(wanted, available)
       /\ visible = Projection(selected)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Projection, Effective, Projects, Rows, All

THEOREM Preservation == Inv /\ Next => Inv'
<1>1. Inv /\ Select => Inv'
  BY SMT DEF Inv, Select, Effective, Projection
<1>2. Inv /\ Availability => Inv'
  BY SMT DEF Inv, Availability, Effective, Projection
<1> QED BY <1>1, <1>2 DEF Next

\* words: The eligible quiet project retains its tab despite having no matching issues.
THEOREM QuietTab == Inv /\ "quiet" \in available =>
  /\ "quiet" \in Tabs(available) /\ Projection("quiet") = {}
BY SMT DEF Inv, Tabs, Projection, Repo, Rows, All

\* words: Without eligible projects there are no tabs and every row is visible.
THEOREM NoTabs == Inv /\ available = {} => /\ Tabs(available) = {} /\ visible = Rows
<1>1. Inv /\ available = {} => selected = All
  BY SMT DEF Inv, Effective
<1>2. Projection(All) = Rows
  BY SMT DEF Projection
<1>3. Inv /\ available = {} => Tabs(available) = {}
  BY SMT DEF Tabs
<1> QED BY <1>1, <1>2, <1>3 DEF Inv
====
