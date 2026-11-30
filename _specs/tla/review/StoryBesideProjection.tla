---- MODULE StoryBesideProjection ----
EXTENDS Integers, TLAPS
\* models: ui/src/features/review/story/story.ts
VARIABLES left, right, index
vars == <<left, right, index>>
\* words: Each of two steps has no node or one of two displayed nodes.
Nodes == {"none", "a", "b"}
Init == left = "none" /\ right = "none" /\ index = 0
\* code: ui/src/features/review/story/story.ts:47
\* words: Display observes a bounded story and the selected step.
Observe == /\ left' \in Nodes /\ right' \in Nodes /\ index' \in 0..2
Spec == Init /\ [][Observe]_vars
\* words: The opening has no focus; another step uses its own node or its neighbor's node.
Beside == CASE index = 0 -> "none"
          [] index = 1 -> IF left # "none" THEN left ELSE right
          [] OTHER -> IF right # "none" THEN right ELSE left
\* words: A displayed step keeps its own node, or borrows one when available.
Safe == /\ left \in Nodes /\ right \in Nodes /\ index \in 0..2
        /\ (index = 0 => Beside = "none")
        /\ (index = 1 /\ left # "none" => Beside = left)
        /\ (index = 2 /\ right # "none" => Beside = right)
        /\ (index # 0 /\ (left # "none" \/ right # "none") => Beside # "none")
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Beside, Nodes
THEOREM StepSafety == Safe /\ Observe => Safe'
BY DEF Safe, Observe, Beside, Nodes
====
