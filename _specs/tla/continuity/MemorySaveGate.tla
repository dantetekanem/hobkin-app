---- MODULE MemorySaveGate ----
\* models: host/src/memories.ts, packages/hobkin/src/cli/memories.mjs
CONSTANT Versions
VARIABLES supplied, checked, current, forwarded, saved
\* words: The initial observation has matching versions and no refused operation.
Init == \E v \in Versions : supplied = v /\ checked = v /\ current = v /\ forwarded = TRUE /\ saved = TRUE
\* code: host/src/memories.ts:131
\* code: packages/hobkin/src/cli/memories.mjs:804
\* words: The host forwards a matching known version; the runtime checks again against its own observation.
Save == \E s, h, r \in Versions :
  /\ supplied' = s /\ checked' = h /\ current' = r
  /\ forwarded' = (s = h) /\ saved' = (s = h /\ s = r)
\* words: A successful modeled save matches both observations, not just the host snapshot.
Safe == /\ forwarded = (supplied = checked)
        /\ saved = (forwarded /\ supplied = current)
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe
THEOREM SaveSafe == Save => Safe'
BY DEF Save, Safe
====
