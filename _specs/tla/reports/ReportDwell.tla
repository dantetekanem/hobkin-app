---- MODULE ReportDwell ----
\* models: ui/src/features/reports/store.ts
EXTENDS TLC
\* Coverage-only history flags distinguish return transitions from revisits.
VARIABLES mounted, connected, sameHome, selected, alreadyRead, armed, emitted, returnedHome, reconnected
vars == <<mounted, connected, sameHome, selected, alreadyRead, armed, emitted, returnedHome, reconnected>>
\* words: A mounted reader starts connected in its own home with its unread report selected.
Init == /\ mounted = TRUE /\ connected = TRUE /\ sameHome = TRUE
        /\ selected = TRUE /\ alreadyRead = FALSE /\ armed = TRUE /\ emitted = FALSE
        /\ returnedHome = FALSE /\ reconnected = FALSE
\* code: ui/src/features/reports/store.ts:118
\* words: Losing the link cancels the timer.
Disconnect == /\ connected' = FALSE /\ armed' = FALSE /\ UNCHANGED <<mounted, sameHome, selected, alreadyRead, emitted, returnedHome, reconnected>>
\* code: ui/src/features/reports/store.ts:120
\* words: Reconnection starts a fresh timer only for a still mounted same-home reader whose report is still unread.
Reconnect == /\ connected' = TRUE /\ armed' = (mounted /\ sameHome /\ ~emitted /\ ~alreadyRead) /\ reconnected' = TRUE /\ UNCHANGED <<mounted, sameHome, selected, alreadyRead, emitted, returnedHome>>
\* code: ui/src/features/reports/store.ts:134
\* words: Moving home cancels the timer and the reader no longer belongs to that home.
ChangeHome == /\ sameHome' = FALSE /\ armed' = FALSE /\ UNCHANGED <<mounted, connected, selected, alreadyRead, emitted, returnedHome, reconnected>>
\* code: ui/src/features/reports/store.ts:293
\* words: Selection may move away from the watched report.
Deselect == /\ selected' = FALSE /\ UNCHANGED <<mounted, connected, sameHome, alreadyRead, armed, emitted, returnedHome, reconnected>>
\* code: ui/src/features/reports/store.ts:123
\* words: An explicit click or Mark all as read marks the report read so dwell will not emit a duplicate read.
MarkAlreadyRead == /\ ~alreadyRead /\ alreadyRead' = TRUE /\ UNCHANGED <<mounted, connected, sameHome, selected, armed, emitted, returnedHome, reconnected>>
\* code: ui/src/features/reports/store.ts:138
\* words: Unmounting cancels the timer.
Unmount == /\ mounted' = FALSE /\ armed' = FALSE /\ UNCHANGED <<connected, sameHome, selected, alreadyRead, emitted, returnedHome, reconnected>>
\* code: ui/src/features/reports/store.ts:124
\* words: At a full dwell, mark a request sent only if the report is still selected and not already read; a failed request can later be rearmed.
Elapsed == /\ armed /\ armed' = FALSE /\ emitted' = (emitted \/ (selected /\ ~alreadyRead)) /\ UNCHANGED <<mounted, connected, sameHome, selected, alreadyRead, returnedHome, reconnected>>
\* code: ui/src/features/reports/store.ts:126
\* words: A rejected read clears the recorded bit; it does not itself start another timer.
Reject == emitted /\ emitted' = FALSE /\ UNCHANGED <<mounted, connected, sameHome, selected, alreadyRead, armed, returnedHome, reconnected>>
\* code: ui/src/features/reports/store.ts:134
\* words: A later change back to the reader's original home can arm a fresh timer while still unread.
ComeHome == ~sameHome /\ sameHome' = TRUE /\ armed' = (mounted /\ connected /\ ~emitted /\ ~alreadyRead) /\ returnedHome' = TRUE /\ UNCHANGED <<mounted, connected, selected, alreadyRead, emitted, reconnected>>
\* words: These are the lifetime events of one reader.
Next == Disconnect \/ Reconnect \/ ChangeHome \/ ComeHome \/ Deselect \/ MarkAlreadyRead \/ Unmount \/ Elapsed \/ Reject
\* words: A timer can only be live while mounted, connected, in its own home and not yet recorded.
SafeTimer == armed => mounted /\ connected /\ sameHome /\ ~emitted
\* words: A new emission can occur only while the correct reader is still active and not already read.
SafeEmission == (~emitted /\ emitted') => mounted /\ connected /\ sameHome /\ selected /\ armed /\ ~alreadyRead
\* words: A single reader follows the lifetime events from its initial mount.
Spec == Init /\ [][Next]_vars
THEOREM InitSafe == Init => SafeTimer
BY DEF Init, SafeTimer
THEOREM StepSafe == SafeTimer /\ [Next]_vars => SafeTimer'
BY DEF SafeTimer, Next, Disconnect, Reconnect, ChangeHome, ComeHome, Deselect, MarkAlreadyRead, Unmount, Elapsed, Reject, vars
THEOREM EmissionSafe == SafeTimer /\ [Next]_vars => SafeEmission
BY DEF SafeTimer, SafeEmission, Next, Disconnect, Reconnect, ChangeHome, ComeHome, Deselect, MarkAlreadyRead, Unmount, Elapsed, Reject, vars
====
