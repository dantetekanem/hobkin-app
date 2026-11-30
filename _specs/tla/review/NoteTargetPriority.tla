---- MODULE NoteTargetPriority ----
EXTENDS TLAPS
\* models: shared/review/notes.ts
VARIABLES lines, wire, node, target
vars == <<lines, wire, node, target>>
\* words: The most particular available focus determines the note target.
Priority(l, w, n) == IF l THEN "lines" ELSE IF w THEN "wire" ELSE IF n THEN "node" ELSE "step"
\* words: Every observation chooses the most particular available focus.
Safe == /\ lines \in BOOLEAN /\ wire \in BOOLEAN /\ node \in BOOLEAN
        /\ target = Priority(lines, wire, node)
\* words: Initially only the story step is focused.
Init == /\ lines = FALSE /\ wire = FALSE /\ node = FALSE /\ target = "step"
\* code: shared/review/notes.ts:94
\* words: Observe any combination of code selection, wire and node focus.
Observe == /\ lines' \in BOOLEAN /\ wire' \in BOOLEAN /\ node' \in BOOLEAN
           /\ target' = Priority(lines', wire', node')
Spec == Init /\ [][Observe]_vars
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Priority
THEOREM ObserveSafety == Safe /\ [Observe]_vars => Safe'
BY DEF Safe, Observe, vars
====
