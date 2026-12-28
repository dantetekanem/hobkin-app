---- MODULE ProfileReview ----
\* models: host/src/model-profiles.ts, host/src/host.ts, host/src/client-tool.ts, shared/commands/registry.ts, shared/tiers/profiles.ts, host/src/pi.ts
\* words: A setup comparison can check a large key-backed catalog once, only after approval for that account.
EXTENDS TLAPS
VARIABLES phase, eligible, current, approved, called, accepted
vars == <<phase, eligible, current, approved, called, accepted>>

\* words: Only a large API catalog with an available stronger reviewer and a native confirmation route qualifies.
Init == /\ phase = "local" /\ eligible \in BOOLEAN /\ current = TRUE
        /\ approved = FALSE /\ called = FALSE /\ accepted = FALSE
\* words: Ordinary comparisons stay in the main chat. No second request is needed.
\* code: host/src/model-profiles.ts:45
Local == /\ phase = "local" /\ ~eligible /\ phase' = "done"
         /\ UNCHANGED <<eligible, current, approved, called, accepted>>
\* words: The native prompt authorizes this specific reviewer or leaves the proposals local.
\* code: host/src/model-profiles.ts:53
Consent == /\ phase = "local" /\ eligible /\ current
           /\ approved' \in BOOLEAN /\ phase' = IF approved' THEN "ready" ELSE "done"
           /\ UNCHANGED <<eligible, current, called, accepted>>
\* words: The application, catalog or turn changed, or the deadline elapsed.
\* code: host/src/model-profiles.ts:48
Invalidate == /\ current /\ current' = FALSE
              /\ UNCHANGED <<phase, eligible, approved, called, accepted>>
\* words: A stale request stops, including an in-flight request whose result is no longer usable.
\* code: host/src/model-profiles.ts:54
Discard == /\ ~current /\ phase # "done" /\ phase' = "done"
           /\ UNCHANGED <<eligible, current, approved, called, accepted>>
\* words: One strictly bounded request sends catalog facts, never the user's conversation.
\* code: host/src/model-profiles.ts:23
Dispatch == /\ phase = "ready" /\ current /\ approved /\ eligible
            /\ phase' = "checking" /\ called' = TRUE
            /\ UNCHANGED <<eligible, current, approved, accepted>>
\* words: Only valid in-catalog choices can replace the local suggestions. Neither result saves settings.
\* code: host/src/model-profiles.ts:65
Finish == /\ phase = "checking" /\ current
          /\ phase' = "done" /\ accepted' \in BOOLEAN
          /\ UNCHANGED <<eligible, current, approved, called>>
Next == Local \/ Consent \/ Invalidate \/ Discard \/ Dispatch \/ Finish
Spec == Init /\ [][Next]_vars
\* words: A review presupposes approval. No state that has issued one can dispatch again.
Safe == /\ (called => (eligible /\ approved /\ phase \in {"checking", "done"}))
        /\ (phase = "checking" => called)
        /\ (accepted => (called /\ phase = "done"))
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Local, Consent, Invalidate, Discard, Dispatch, Finish, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
THEOREM OneDispatch == Safe /\ Dispatch => (~called /\ current /\ approved /\ eligible)
BY SMT DEF Safe, Dispatch
THEOREM SameCatalog == ~accepted /\ accepted' /\ Next => current
BY SMT DEF Next, Local, Consent, Invalidate, Discard, Dispatch, Finish, vars
====
