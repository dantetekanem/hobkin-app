---- MODULE GitHubStackLists ----
EXTENDS TLAPS
\* models: integrations/github/window/page-order.ts
VARIABLES location, mine, requested
Layers == {1, 2}
Lists == {"mine", "requested"}

\* words: A list contains precisely the layers assigned to it, retaining their original layer identities.
Projection(loc, list) == {n \in Layers : loc[n] = list}

\* words: Both layers initially belong to the user's list.
Init == /\ location = [n \in Layers |-> "mine"]
        /\ mine = Layers /\ requested = {}

\* code: integrations/github/window/page-order.ts:69
\* words: Observing the two lists projects their layers from the same stack.
Observe == /\ location' \in [Layers -> Lists]
           /\ mine' = Projection(location', "mine")
           /\ requested' = Projection(location', "requested")

\* words: The two lists partition one stack without losing or duplicating its layers.
Inv == /\ location \in [Layers -> Lists]
       /\ mine = Projection(location, "mine")
       /\ requested = Projection(location, "requested")
       /\ mine \cup requested = Layers /\ mine \cap requested = {}

\* SMTT("r5") limits the solver by the work it does. Plain SMT also gives up on a step after 5 seconds of wall clock, so a
\* Mac that slept or stalled during a check failed both steps here, which take a tenth of a second.
THEOREM Initialization == Init => Inv
BY SMTT("r5") DEF Init, Inv, Projection, Layers, Lists

THEOREM Preservation == Inv /\ Observe => Inv'
BY SMTT("r5") DEF Inv, Observe, Projection, Layers, Lists
====
