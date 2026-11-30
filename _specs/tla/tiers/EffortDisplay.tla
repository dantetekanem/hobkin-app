---- MODULE EffortDisplay ----
\* models: shared/tiers/from-pi.ts
EXTENDS Sequences
CONSTANT Known, Unknown
VARIABLES listed, shown

\* words: A two-entry catalog observation can contain a recognized or unrecognized level.
Inputs == {<<a,b>> : a \in Known \cup Unknown, b \in Known \cup Unknown}

\* words: Keep recognized levels in their original order.
Project(s) == IF s[1] \in Known THEN
                 IF s[2] \in Known THEN s ELSE <<s[1]>>
              ELSE IF s[2] \in Known THEN <<s[2]>> ELSE <<>>

\* words: The initial display reflects a catalog observation.
Init == /\ listed \in Inputs /\ shown = Project(listed)

\* code: shared/tiers/from-pi.ts:10
\* words: Refresh the displayed levels from a new observation.
Observe == /\ listed' \in Inputs /\ shown' = Project(listed')

\* words: A refresh never introduces an unlisted level or changes its order.
DisplayOK == /\ listed \in Inputs /\ shown = Project(listed)

THEOREM Initial == Init => DisplayOK
BY DEF Init, DisplayOK

THEOREM Refresh == Observe => DisplayOK'
BY DEF Observe, DisplayOK

THEOREM RetainOrder == DisplayOK /\ listed[1] \in Known /\ listed[2] \in Known => shown = listed
BY DEF DisplayOK, Project
====
