---- MODULE ReviewPanelShare ----
\* models: ui/src/features/review/code/CodePanel.tsx, ui/src/features/review/state/memory.ts, ui/src/features/review/ReviewScreen.tsx
EXTENDS Integers, TLC, TLAPS
VARIABLES share, saved
vars == <<share, saved>>
\* words: Requests include below, inside and above the allowed percentage range.
Requests == {0, 20, 30, 45, 70, 100}
\* words: Finite requested percentages are limited to the allowed range.
Clamp(n) == IF n < 20 THEN 20 ELSE IF n > 70 THEN 70 ELSE n
\* words: A fresh panel uses thirty percent and has no saved share.
Init == share = 30 /\ saved = 0
\* code: ui/src/features/review/code/CodePanel.tsx:197
\* words: Resizing clamps the request and records the clamped share.
Resize == \E n \in Requests: /\ share' = Clamp(n) /\ saved' = share'
\* code: ui/src/features/review/state/memory.ts:446
\* words: Reopening with a saved share restores it, otherwise the default applies.
Restore == /\ share' = (IF saved = 0 THEN 30 ELSE saved) /\ UNCHANGED saved
\* words: The panel can resize or restore.
Next == Resize \/ Restore
\* words: The displayed share is within bounds, and a saved share matches it.
SafeShare == share \in 20..70 /\ (saved = 0 \/ saved = share)
\* words: The model starts fresh and only changes on resize or restore.
Spec == Init /\ [][Next]_vars
\* words: A fresh share is valid.
THEOREM InitialShare == Init => SafeShare
BY DEF Init, SafeShare
\* words: Resizing or restoring preserves bounds and saved-share agreement.
THEOREM PreserveShare == SafeShare /\ [Next]_vars => SafeShare'
BY DEF SafeShare, Next, Resize, Restore, Clamp, Requests, vars
====
