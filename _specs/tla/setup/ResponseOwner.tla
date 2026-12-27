---- MODULE ResponseOwner ----
\* models: ui/src/features/onboarding/Storyteller.tsx ui/src/features/onboarding/usage-ask.ts ui/src/features/settings/usage-upload.ts host/src/questions.ts
\* words: A single in-flight response belongs to its original step, question revision or usage read, never its replacement.
EXTENDS TLAPS
VARIABLES source, live, pending, applied, ignored, changed
vars == <<source, live, pending, applied, ignored, changed>>
Init == /\ source \in {"field", "question", "usage"} /\ live = TRUE /\ pending = TRUE
        /\ applied = FALSE /\ ignored = FALSE /\ changed = FALSE
\* code: ui/src/features/onboarding/Storyteller.tsx:573
Back == /\ source = "field" /\ pending /\ live /\ live' = FALSE
        /\ UNCHANGED <<source, pending, applied, ignored, changed>>
\* code: ui/src/features/onboarding/story.ts:111
Reask == /\ source = "question" /\ pending /\ live /\ live' = FALSE
         /\ UNCHANGED <<source, pending, applied, ignored, changed>>
\* code: ui/src/features/onboarding/usage-ask.ts:50
Saved == /\ source = "usage" /\ pending /\ live /\ live' = FALSE /\ changed' = TRUE
         /\ UNCHANGED <<source, pending, applied, ignored>>
\* code: ui/src/features/onboarding/Storyteller.tsx:760
Resolve == /\ pending /\ live /\ applied' = TRUE /\ pending' = FALSE
           /\ UNCHANGED <<source, live, ignored, changed>>
\* A stale callback returns without advancing. A stale revision is refused by the host.
\* code: host/src/questions.ts:199
Discard == /\ pending /\ ~live /\ ignored' = TRUE /\ pending' = FALSE
           /\ UNCHANGED <<source, live, applied, changed>>
Next == Back \/ Reask \/ Saved \/ Resolve \/ Discard
Spec == Init /\ [][Next]_vars
Safe == /\ (applied => live /\ ~pending /\ ~ignored)
        /\ (ignored => ~live /\ ~pending)
        /\ (changed => ~live /\ ~applied)
THEOREM Initial == Init => Safe
BY DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Back, Reask, Saved, Resolve, Discard, vars
THEOREM Owned == Spec => []Safe
BY Initial, Step, PTL DEF Spec
====
