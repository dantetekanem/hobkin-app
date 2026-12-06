---- MODULE ProviderSettingSave ----
\* models: ui/src/features/settings/claude-code-save.ts, ui/src/features/settings/antigravity-save.ts
\* words: One setting's optimistic edit, quiet time, serialized host save, and rollback. Other fields, reads and direct tier changes are outside this model.
EXTENDS Naturals
Values == {0, 1, 2}
None == 3
VARIABLES shown, saved, pending, sending, timer, failed, expired
vars == <<shown,saved,pending,sending,timer,failed,expired>>
TypeOK == /\ shown \in Values /\ saved \in Values /\ pending \in Values \cup {None} /\ sending \in Values \cup {None}
          /\ timer \in BOOLEAN /\ failed \in BOOLEAN /\ expired \in BOOLEAN
Init == /\ shown = 0 /\ saved = 0 /\ pending = None /\ sending = None
        /\ timer = FALSE /\ failed = FALSE /\ expired = FALSE
\* code: ui/src/features/settings/claude-code-save.ts:64
Edit(v) == /\ shown' = v /\ pending' = v /\ timer' = TRUE /\ failed' = FALSE
           /\ saved' = IF pending = None /\ sending = None THEN shown ELSE saved
           /\ UNCHANGED <<sending,expired>>
\* code: ui/src/features/settings/claude-code-save.ts:40
Flush == /\ pending # None /\ sending = None
         /\ sending' = pending /\ pending' = None /\ timer' = FALSE
         /\ UNCHANGED <<shown,saved,failed,expired>>
\* code: ui/src/features/settings/claude-code-save.ts:41
BusyTimer == /\ timer /\ sending # None /\ timer' = FALSE /\ expired' = TRUE
             /\ UNCHANGED <<shown,saved,pending,sending,failed>>
\* code: ui/src/features/settings/claude-code-save.ts:46
Accepted == /\ sending # None /\ saved' = sending
            /\ shown' = IF pending = None THEN sending ELSE pending
            /\ IF pending # None /\ ~timer THEN /\ sending' = pending /\ pending' = None
                                          ELSE /\ sending' = None /\ pending' = pending
            /\ UNCHANGED <<timer,failed,expired>>
\* code: ui/src/features/settings/claude-code-save.ts:49
Refused == /\ sending # None /\ pending' = None /\ sending' = None /\ timer' = FALSE
           /\ shown' = saved /\ failed' = TRUE
           /\ UNCHANGED <<saved,expired>>
\* Flush on a quiet timer, or inline following an acknowledgement with no outstanding timer (Accepted).
Next == \/ \E v \in Values : Edit(v) \/ (timer /\ Flush) \/ BusyTimer \/ Accepted \/ Refused
Spec == Init /\ [][Next]_vars
\* words: The latest optimistic edit remains shown while a previous save is in flight; the idle display agrees with the last saved value.
DisplayCoherent == shown = IF pending # None THEN pending ELSE IF sending # None THEN sending ELSE saved
\* words: A failed save rolls back and cancels its queued changes, leaving the previous saved value onscreen.
FailureSettled == failed => pending = None /\ sending = None /\ ~timer /\ shown = saved
====
