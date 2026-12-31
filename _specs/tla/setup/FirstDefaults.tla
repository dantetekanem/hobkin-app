---- MODULE FirstDefaults ----
\* models: host/src/first-models.ts host/src/owner.ts ui/src/features/onboarding/SetupStatus.tsx ui/src/features/onboarding/Storyteller.tsx
\* words: Sign-in can finish before chat startup. The ten-second hint never decides the model or blocks the story.
EXTENDS TLAPS
VARIABLES phase, owner, slow, lead, checks, tiers, edited, applied, binding
vars == <<phase, owner, slow, lead, checks, tiers, edited, applied, binding>>
Init == /\ phase = "waiting" /\ owner \in {"opening", "live"} /\ slow = FALSE
        /\ lead = "empty" /\ checks = "empty" /\ tiers = "empty" /\ edited = FALSE
        /\ applied = FALSE /\ binding = "unknown"
\* words: A delayed hint, not a startup deadline or a second attempt.
\* code: ui/src/features/onboarding/SetupStatus.tsx:11
Hint == /\ phase = "waiting" /\ owner = "opening" /\ slow' = TRUE
        /\ UNCHANGED <<phase, owner, lead, checks, tiers, edited, applied, binding>>
\* code: host/src/owner.ts:533
Opened == /\ owner = "opening" /\ phase = "waiting" /\ owner' = "live" /\ slow' = FALSE
          /\ UNCHANGED <<phase, lead, checks, tiers, edited, applied, binding>>
\* code: host/src/owner.ts:537
Failed == /\ owner = "opening" /\ phase = "waiting" /\ owner' = "failed" /\ slow' = FALSE
          /\ phase' = "rejected" /\ UNCHANGED <<lead, checks, tiers, edited, applied, binding>>
\* words: A replaced or stopped startup has no authority to save or confirm another session.
\* code: host/src/owner.ts:786
\* code: ui/src/features/onboarding/Storyteller.tsx:258
Lost == /\ phase \in {"waiting", "reading", "saved"} /\ owner # "gone"
        /\ owner' = "gone" /\ slow' = FALSE
        /\ phase' = IF phase = "saved" THEN "checked" ELSE "rejected"
        /\ UNCHANGED <<lead, checks, tiers, edited, applied, binding>>
\* words: Use the launcher's current model only when its command still lists the same provider and id. Catalog contents are abstracted.
\* code: host/src/owner.ts:795
\* code: host/src/first-models.ts:61
Read == /\ phase = "waiting" /\ owner = "live" /\ lead = "empty" /\ phase' = "reading"
        /\ UNCHANGED <<owner, slow, lead, checks, tiers, edited, applied, binding>>
\* code: host/src/first-models.ts:45
Edit == /\ phase \in {"waiting", "reading"} /\ lead' = "user" /\ edited' = TRUE
        /\ UNCHANGED <<phase, owner, slow, checks, tiers, applied, binding>>
\* code: host/src/first-models.ts:59
Reject == /\ (phase = "reading" \/ (phase = "waiting" /\ owner = "live" /\ edited))
          /\ phase' = "rejected" /\ UNCHANGED <<owner, slow, lead, checks, tiers, edited, applied, binding>>
\* code: host/src/first-models.ts:43
Save == /\ phase = "reading" /\ owner = "live" /\ ~edited /\ phase' = "saved"
        /\ lead' = "default" /\ checks' = "default" /\ tiers' = "default"
        /\ UNCHANGED <<owner, slow, edited, applied, binding>>
\* words: A matching live model AND effort, already in use or just applied, are required for success.
\* code: host/src/owner.ts:821
Live == /\ phase = "saved" /\ owner = "live" /\ phase' = "checked"
        /\ binding' \in {"matches", "different", "unknown"} /\ applied' = (binding' = "matches")
        /\ UNCHANGED <<owner, slow, lead, checks, tiers, edited>>
Next == Hint \/ Opened \/ Failed \/ Lost \/ Read \/ Edit \/ Reject \/ Save \/ Live
Spec == Init /\ [][Next]_vars
Safe == /\ (edited <=> lead = "user") /\ (lead = "default" <=> phase \in {"saved","checked"})
        /\ (checks = "default" <=> lead = "default") /\ tiers = checks
        /\ (slow => phase = "waiting" /\ owner = "opening")
        /\ (phase \in {"reading", "saved"} => owner = "live")
        /\ (owner = "opening" => phase = "waiting")
        /\ (applied <=> binding = "matches") /\ (applied => phase = "checked" /\ owner = "live")
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Hint, Opened, Failed, Lost, Read, Edit, Reject, Save, Live, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
