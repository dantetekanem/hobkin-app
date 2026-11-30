---- MODULE NoticeFold ----
EXTENDS Naturals, TLAPS
\* models: ui/src/features/chat/conversation.ts
VARIABLE sameDay, sameText, sameTone, rows, firstCount
vars == <<sameDay, sameText, sameTone, rows, firstCount>>
\* words: Two consecutive ordinary notices fold only when their day, words and tone agree.
CanFold(d, t, n) == d /\ t /\ n
\* words: Observe two ordinary notices with independently varying equality facts.
Observation(d, t, n) == /\ sameDay = d /\ sameText = t /\ sameTone = n
                       /\ rows = (IF CanFold(d,t,n) THEN 1 ELSE 2)
                       /\ firstCount = (IF CanFold(d,t,n) THEN 2 ELSE 1)
Init == Observation(FALSE, FALSE, FALSE)
\* code: ui/src/features/chat/conversation.ts:201
\* words: Rebuild the displayed rows for the next pair of ordinary notices.
Observe == \E d,t,n \in BOOLEAN:
  /\ sameDay' = d /\ sameText' = t /\ sameTone' = n
  /\ rows' = (IF CanFold(d,t,n) THEN 1 ELSE 2)
  /\ firstCount' = (IF CanFold(d,t,n) THEN 2 ELSE 1)
Spec == Init /\ [][Observe]_vars
\* words: The two notices are accounted for and differing observations never fold.
Safe == /\ rows + firstCount = 3
        /\ IF CanFold(sameDay,sameText,sameTone) THEN rows = 1 /\ firstCount = 2
           ELSE rows = 2 /\ firstCount = 1
THEOREM InitSafe == Init => Safe
BY SMT DEF Init, Observation, Safe, CanFold
THEOREM StepSafe == Safe /\ Observe => Safe'
BY SMT DEF Observe, Observation, Safe, CanFold
====
