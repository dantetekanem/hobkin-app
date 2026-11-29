---- MODULE ChatFollow ----
\* models: ui/src/features/chat/follow.ts
EXTENDS TLAPS
VARIABLE following
vars == <<following>>
\* words: The conversation starts following the newest message.
Init == following = TRUE
\* code: ui/src/features/chat/follow.ts:37
\* words: An explicit read-up or unfolding a row stops following.
Hold == following' = FALSE
\* code: ui/src/features/chat/follow.ts:46
\* words: An explicit jump or downward scroll to the end resumes following.
Resume == following' = TRUE
\* code: ui/src/features/chat/follow.ts:53
\* words: Layout movement alone, without a drag or downward move to the end, preserves following.
Layout == UNCHANGED following
\* words: Settling an unfolded row follows precisely when its end is visible.
Settle == \E atEnd \in BOOLEAN: following' = atEnd
\* words: These are the abstract follow transitions; top and pressed are event classification inputs.
Next == Hold \/ Resume \/ Layout \/ Settle
Spec == Init /\ [][Next]_vars
\* words: Follow state remains boolean.
TypeOK == following \in BOOLEAN
THEOREM InitType == Init => TypeOK
BY DEF Init, TypeOK
THEOREM StepType == TypeOK /\ Next => TypeOK'
BY SMT DEF TypeOK, Next, Hold, Resume, Layout, Settle
THEOREM LayoutPreserves == Layout => following' = following
BY DEF Layout
THEOREM HoldStops == Hold => following' = FALSE
BY DEF Hold
THEOREM ResumeFollows == Resume => following' = TRUE
BY DEF Resume
====
