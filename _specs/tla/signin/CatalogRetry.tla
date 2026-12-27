---- MODULE CatalogRetry ----
\* models: host/src/signin.ts host/src/host.ts
\* words: A failed provider open releases its slot. Refresh after a committed login never starts a second login.
EXTENDS TLAPS
VARIABLES phase, committed, uncertain, retried, openingFailed
vars == <<phase, committed, uncertain, retried, openingFailed>>
Init == /\ phase = "closed" /\ committed = FALSE /\ uncertain = FALSE
        /\ retried = FALSE /\ openingFailed = FALSE
\* code: host/src/signin.ts:86
Open == /\ phase = "closed" /\ phase' = "opening" /\ retried' = openingFailed
        /\ UNCHANGED <<committed, uncertain, openingFailed>>
\* code: host/src/signin.ts:87
Reject == /\ phase = "opening" /\ phase' = "closed" /\ openingFailed' = TRUE
          /\ UNCHANGED <<committed, uncertain, retried>>
\* code: host/src/signin.ts:157
Listed == /\ phase = "opening" /\ phase' = "out" /\ UNCHANGED <<committed, uncertain, retried, openingFailed>>
\* code: host/src/signin.ts:201
Login == /\ phase = "out" /\ phase' = "interactive" /\ UNCHANGED <<committed, uncertain, retried, openingFailed>>
\* code: host/src/signin.ts:248
Commit == /\ phase = "interactive" /\ phase' = "checking" /\ committed' = TRUE
          /\ UNCHANGED <<uncertain, retried, openingFailed>>
\* code: host/src/signin.ts:252
Unconfirmed == /\ phase = "checking" /\ phase' = "retry" /\ uncertain' = TRUE
               /\ UNCHANGED <<committed, retried, openingFailed>>
\* code: host/src/signin.ts:157
Refresh == /\ phase = "retry" /\ phase' = "checking" /\ retried' = TRUE
           /\ UNCHANGED <<committed, uncertain, openingFailed>>
\* code: host/src/signin.ts:160
Confirm == /\ phase = "checking" /\ phase' = "confirmed" /\ uncertain' = FALSE
           /\ UNCHANGED <<committed, retried, openingFailed>>
Next == Open \/ Reject \/ Listed \/ Login \/ Commit \/ Unconfirmed \/ Refresh \/ Confirm
Spec == Init /\ [][Next]_vars
Safe == /\ (committed <=> phase \in {"checking", "retry", "confirmed"})
        /\ (uncertain => committed /\ phase # "confirmed")
THEOREM Initial == Init => Safe
BY DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Open, Reject, Listed, Login, Commit, Unconfirmed, Refresh, Confirm, vars
THEOREM Recover == Spec => []Safe
BY Initial, Step, PTL DEF Spec
====
