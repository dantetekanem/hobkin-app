---- MODULE ReportDwell ----
\* models: ui/src/features/reports/store.ts
EXTENDS TLC
VARIABLES mounted, connected, sameHome, selected, armed, emitted
vars == <<mounted, connected, sameHome, selected, armed, emitted>>
\* words: A mounted reader starts connected in its own home with its report selected.
Init == /\ mounted = TRUE /\ connected = TRUE /\ sameHome = TRUE
        /\ selected = TRUE /\ armed = TRUE /\ emitted = FALSE
\* code: ui/src/features/reports/store.ts:51
\* words: Losing the link cancels the timer.
Disconnect == /\ connected' = FALSE /\ armed' = FALSE /\ UNCHANGED <<mounted, sameHome, selected, emitted>>
\* code: ui/src/features/reports/store.ts:51
\* words: Reconnection starts a fresh timer only for a still mounted same-home reader.
Reconnect == /\ connected' = TRUE /\ armed' = (mounted /\ sameHome /\ ~emitted) /\ UNCHANGED <<mounted, sameHome, selected, emitted>>
\* code: ui/src/features/reports/store.ts:51
\* words: Moving home cancels the timer and the reader no longer belongs to that home.
ChangeHome == /\ sameHome' = FALSE /\ armed' = FALSE /\ UNCHANGED <<mounted, connected, selected, emitted>>
\* code: ui/src/features/reports/store.ts:56
\* words: Selection may move away from the watched report.
Deselect == /\ selected' = FALSE /\ UNCHANGED <<mounted, connected, sameHome, armed, emitted>>
\* code: ui/src/features/reports/store.ts:70
\* words: Unmounting cancels the timer.
Unmount == /\ mounted' = FALSE /\ armed' = FALSE /\ UNCHANGED <<connected, sameHome, selected, emitted>>
\* code: ui/src/features/reports/store.ts:55
\* words: After a full dwell the timer emits only for the watched selection, once.
Elapsed == /\ armed /\ armed' = FALSE /\ emitted' = (emitted \/ selected) /\ UNCHANGED <<mounted, connected, sameHome, selected>>
\* words: These are the lifetime events of one reader.
Next == Disconnect \/ Reconnect \/ ChangeHome \/ Deselect \/ Unmount \/ Elapsed
\* words: A timer can only be live while mounted, connected, in its own home and not yet recorded.
SafeTimer == armed => mounted /\ connected /\ sameHome /\ ~emitted
\* words: A new emission can occur only while the correct reader is still active.
SafeEmission == (~emitted /\ emitted') => mounted /\ connected /\ sameHome /\ selected /\ armed
\* words: A single reader follows the lifetime events from its initial mount.
Spec == Init /\ [][Next]_vars
THEOREM InitSafe == Init => SafeTimer
BY DEF Init, SafeTimer
THEOREM StepSafe == SafeTimer /\ [Next]_vars => SafeTimer'
BY DEF SafeTimer, Next, Disconnect, Reconnect, ChangeHome, Deselect, Unmount, Elapsed, vars
THEOREM EmissionSafe == SafeTimer /\ [Next]_vars => SafeEmission
BY DEF SafeTimer, SafeEmission, Next, Disconnect, Reconnect, ChangeHome, Deselect, Unmount, Elapsed, vars
====
