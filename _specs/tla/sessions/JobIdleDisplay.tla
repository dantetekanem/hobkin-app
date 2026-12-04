---- MODULE JobIdleDisplay ----
\* models: ui/src/lib/host/frame.ts
VARIABLES phase, marked, idle
vars == <<phase, marked, idle>>
\* words: The display reads a host snapshot, including stale idle markers on ended runs.
Phases == {"running", "waiting", "completed", "interrupted"}
\* words: An idle badge belongs only to a running snapshot with an explicit idle marker.
Badge(p, m) == p = "running" /\ m = TRUE
\* words: Start with a running snapshot without an idle marker.
Init == phase = "running" /\ marked = FALSE /\ idle = FALSE
\* words: A fresh snapshot replaces the visible badge, regardless of the previous snapshot.
\* code: ui/src/lib/host/frame.ts:203
Observe == /\ phase' \in Phases /\ marked' \in BOOLEAN
           /\ idle' = Badge(phase', marked')
Next == Observe
\* words: Neither waiting nor ended snapshots show the idle badge, even with a stale marker.
Safe == /\ phase \in Phases /\ marked \in BOOLEAN /\ idle = Badge(phase, marked)
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe, Badge, Phases
THEOREM StepSafe == Safe /\ Next => Safe'
BY DEF Safe, Next, Observe, Badge
====
