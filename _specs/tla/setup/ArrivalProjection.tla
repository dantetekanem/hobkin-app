---- MODULE ArrivalProjection ----
EXTENDS Naturals, Sequences, TLAPS
\* models: ui/src/features/onboarding/world-geometry.ts
VARIABLES wide, landings

\* words: Landings project horizontal thousandths, scale percent and drawing layer.
Narrow == <<<<700,60,45>>, <<645,72,60>>, <<545,92,60>>, <<500,100,60>>>>
Wide == <<<<700,60,45>>, <<645,72,60>>, <<590,83,60>>, <<545,92,60>>, <<500,100,60>>>>
\* words: The width class determines the planned arrival trace.
Plan(w) == IF w THEN Wide ELSE Narrow
\* words: Begin with the narrow plan.
Init == wide = FALSE /\ landings = Plan(wide)
\* code: ui/src/features/onboarding/world-geometry.ts:275
\* words: Observe a viewport and project its planned hop landings.
Observe == /\ wide' \in BOOLEAN /\ landings' = Plan(wide')
\* words: A viewport observation is the only transition.
Next == Observe
\* words: Only the first landing is behind the hill; the last is centered at full scale.
Safe == /\ landings = Plan(wide)
        /\ Len(landings) = (IF wide THEN 5 ELSE 4)
        /\ landings[1] = <<700,60,45>>
        /\ landings[Len(landings)] = <<500,100,60>>
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe, Plan, Narrow, Wide
THEOREM Preserved == Observe => Safe'
BY DEF Observe, Safe, Plan, Narrow, Wide
====
