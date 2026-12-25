---- MODULE ExperimentalIntegration ----
\* models: host/src/integration-host.ts
\* models: host/src/integration-pauses.ts
\* models: integrations/conference-room/host.ts
\* models: integrations/conference-room/coordinator.ts
\* words: An experiment needs opt-in in this home. Disabling revokes its lifetime, cannot stop a room and never erases history.
EXTENDS Naturals, TLAPS
\* One home and one bundled experiment. The serialized setting change spans
\* asynchronous setup. Publishing indexes and the marker is one synchronous
\* commit. 'visible' represents host handlers, tool and timeline admissions.
\* 'held' abstracts a nonempty set of reserved sessions until the last release.
\* One arbitrary invitation can be awaiting a folder read across a toggle.
\* 'rejected' records a discarded late completion to observe that transition.
VARIABLES phase, saved, visible, held, history, request, rejected
vars == <<phase, saved, visible, held, history, request, rejected>>

TypeOK == /\ phase \in {"down","off","starting","failed","on"}
          /\ saved \in BOOLEAN /\ visible \in BOOLEAN /\ held \in BOOLEAN
          /\ history \in BOOLEAN /\ rejected \in BOOLEAN
          /\ request \in {"none","fresh","stale"}
Gated == /\ (visible <=> phase = "on")
         /\ (visible => saved)
         /\ (phase \in {"off","starting","failed"} => ~saved)
         /\ (held => visible /\ history)
         /\ (request = "fresh" => visible)
Inv == TypeOK /\ Gated
\* A pre-existing journal may be present even though the owner never opted in.
Init == /\ phase = "down" /\ saved = FALSE /\ visible = FALSE
        /\ held = FALSE /\ history \in BOOLEAN
        /\ request = "none" /\ rejected = FALSE

\* code: host/src/integration-host.ts:403
Boot == /\ phase = "down"
        /\ phase' = IF saved THEN "on" ELSE "off"
        /\ visible' = saved /\ UNCHANGED <<saved, held, history, request, rejected>>
\* code: host/src/integration-host.ts:529
Begin == /\ phase \in {"off","failed"} /\ phase' = "starting"
         /\ UNCHANGED <<saved, visible, held, history, request, rejected>>
\* code: host/src/integration-host.ts:550
Commit == /\ phase = "starting" /\ phase' = "on" /\ saved' = TRUE /\ visible' = TRUE
          /\ UNCHANGED <<held, history, request, rejected>>
\* Setup, registration or persistence failed, or ownership changed during setup.
\* code: host/src/integration-host.ts:554
Fail == /\ phase = "starting" /\ phase' = "failed"
        /\ UNCHANGED <<saved, visible, held, history, request, rejected>>
\* code: integrations/conference-room/coordinator.ts:108
Invite == /\ visible /\ request = "none" /\ request' = "fresh"
          /\ UNCHANGED <<phase, saved, visible, held, history, rejected>>
\* code: integrations/conference-room/coordinator.ts:129
Admit == /\ request = "fresh" /\ request' = "none"
         /\ held' = TRUE /\ history' = TRUE
         /\ UNCHANGED <<phase, saved, visible, rejected>>
\* code: integrations/conference-room/coordinator.ts:173
Release == /\ held /\ held' = FALSE
           /\ UNCHANGED <<phase, saved, visible, history, request, rejected>>

Fence == request' = IF request = "fresh" THEN "stale" ELSE request
\* A rejected pause (a live session or an unwritable preference) stutters.
\* code: host/src/integration-host.ts:466
Disable == /\ visible /\ ~held /\ phase' = "off" /\ saved' = FALSE
           /\ visible' = FALSE /\ Fence /\ UNCHANGED <<held, history, rejected>>
\* code: host/src/integration-host.ts:980
Shutdown == /\ phase # "down" /\ phase' = "down" /\ visible' = FALSE
            /\ held' = FALSE /\ Fence /\ UNCHANGED <<saved, history, rejected>>
\* Re-enabling creates a different instance; the previous coordinator stays closed.
\* code: integrations/conference-room/coordinator.ts:127
Discard == /\ request = "stale" /\ request' = "none" /\ rejected' = TRUE
           /\ UNCHANGED <<phase, saved, visible, held, history>>

\* Only explicit deletion of the last archive changes the nonempty-history bit.
\* Other archive removals stutter here; ArchiveDeletion checks their identity.
\* code: integrations/conference-room/coordinator.ts:248
EraseLast == /\ visible /\ ~held /\ history /\ history' = FALSE
             /\ UNCHANGED <<phase, saved, visible, held, request, rejected>>

Next == Boot \/ Begin \/ Commit \/ Fail \/ Invite \/ Admit \/ Release \/ Disable \/ Shutdown \/ Discard \/ EraseLast
Spec == Init /\ [][Next]_vars
Keep == /\ (history /\ ~history' => EraseLast)
        /\ (saved /\ ~saved' => ~held)
        /\ (~saved /\ saved' => phase = "starting")
        /\ (request = "stale" => request' # "fresh")
HistoryAndConsent == [][Keep]_vars

THEOREM Safe == Spec => []Inv /\ HistoryAndConsent
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Gated
<1>2. Inv /\ [Next]_vars => Inv' /\ Keep
  <2>1. Inv /\ Boot => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, Boot, Keep
  <2>2. Inv /\ Begin => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, Begin, Keep
  <2>3. Inv /\ Commit => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, Commit, Keep
  <2>4. Inv /\ Fail => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, Fail, Keep
  <2>5. Inv /\ Invite => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, Invite, Keep
  <2>6. Inv /\ Admit => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, Admit, Keep
  <2>7. Inv /\ Release => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, Release, Keep
  <2>8. Inv /\ Disable => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, Disable, Fence, Keep
  <2>9. Inv /\ Shutdown => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, Shutdown, Fence, Keep
  <2>10. Inv /\ Discard => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, Discard, Keep
  <2>11. Inv /\ UNCHANGED vars => Inv' /\ Keep BY SMT DEF vars, Inv, TypeOK, Gated, Keep
  <2>12. Inv /\ EraseLast => Inv' /\ Keep BY SMT DEF Inv, TypeOK, Gated, EraseLast, Keep
  <2>13. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11, <2>12 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec, HistoryAndConsent
====
