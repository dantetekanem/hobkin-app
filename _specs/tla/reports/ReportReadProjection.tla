---- MODULE ReportReadProjection ----
\* models: packages/hobkin/src/cli/telemetry.mjs, ui/src/features/reports/report.ts, ui/src/features/reports/store.ts
\* words: One listed report in one home. One log writer, atomic file replacements, and a reader that can straddle rotation.
EXTENDS TLAPS, Naturals
VARIABLES log, saved, tail, scan, before, ready, mark, reader
vars == <<log, saved, tail, scan, before, ready, mark, reader>>
\* words: 0 unread, 1 caught up, 2 read. A read wins over coverage. 3 means no operation is in progress.
States == 0..2
Idle == 3
Join(a, b) == IF a >= b THEN a ELSE b
Persisted == Join(saved, log)
\* words: A fresh report in the first publication. The reader distinguishes leaving from never having opened it.
Init == /\ log = 0 /\ saved = 0 /\ tail = Idle /\ scan = Idle /\ before = 0
        /\ ready = TRUE /\ mark = FALSE /\ reader = "closed"

\* code: packages/hobkin/src/cli/telemetry.mjs:87
\* words: A saved read or discussion has precedence, even if the window has already closed.
Read == tail = Idle /\ log' = 2 /\ UNCHANGED <<saved, tail, scan, before, ready, mark, reader>>
\* code: packages/hobkin/src/cli/telemetry.mjs:88
\* words: Coverage can clear an unread mark, not overwrite a real read.
CatchUp == /\ tail = Idle /\ log' = Join(log, 1)
           /\ UNCHANGED <<saved, tail, scan, before, ready, mark, reader>>
\* code: packages/hobkin/src/cli/telemetry.mjs:156
\* words: Split the log at any cut; save the prefix's strongest receipt before replacing the log.
Checkpoint == /\ tail = Idle
              /\ \E prefix, suffix \in States : /\ log = Join(prefix, suffix)
                                                /\ saved' = Join(saved, prefix) /\ tail' = suffix
              /\ UNCHANGED <<log, scan, before, ready, mark, reader>>
\* code: packages/hobkin/src/cli/telemetry.mjs:158
\* words: Only a successful checkpoint allows the writer to discard the prefix. A failed write can stutter.
Trim == /\ tail # Idle /\ log' = tail /\ tail' = Idle
        /\ UNCHANGED <<saved, scan, before, ready, mark, reader>>
\* code: ui/src/features/reports/store.ts:208
\* words: Selecting a report does not issue a receipt.
Open == ready /\ reader' = "open" /\ UNCHANGED <<log, saved, tail, scan, before, ready, mark>>
\* code: ui/src/features/reports/store.ts:320
\* words: Leaving the reader, including a glance before dwell, does not clear the mark.
Glance == reader = "open" /\ reader' = "left" /\ UNCHANGED <<log, saved, tail, scan, before, ready, mark>>
\* code: ui/src/features/reports/store.ts:178
\* words: A restart discards work in progress, not either file, even between the two renames.
Restart == /\ ready' = FALSE /\ mark' = FALSE /\ reader' = "closed"
           /\ scan' = Idle /\ before' = 0 /\ tail' = Idle /\ UNCHANGED <<log, saved>>
\* code: packages/hobkin/src/cli/telemetry.mjs:102
\* words: Read the log first. The history variable before remembers the durable state at the start of this scan.
ReadLog == /\ scan = Idle /\ scan' = log /\ before' = Persisted
           /\ UNCHANGED <<log, saved, tail, ready, mark, reader>>
\* code: ui/src/features/reports/store.ts:459
\* words: Combine the captured log with the checkpoint read second and publish the resulting read mark.
Refresh == /\ scan # Idle /\ ready' = TRUE /\ mark' = (Join(scan, saved) # 0)
           /\ scan' = Idle /\ before' = 0 /\ UNCHANGED <<log, saved, tail, reader>>

Next == Read \/ CatchUp \/ Checkpoint \/ Trim \/ Open \/ Glance \/ Restart \/ ReadLog \/ Refresh
Spec == Init /\ [][Next]_vars
\* code: ui/src/features/reports/store.ts:83
\* words: This report contributes one to the badge if it is listed without a read mark.
Counted == ready /\ ~mark
Typed == /\ log \in States /\ saved \in States /\ before \in States
         /\ tail \in 0..Idle /\ scan \in 0..Idle /\ ready \in BOOLEAN /\ mark \in BOOLEAN
         /\ reader \in {"closed", "open", "left"}
\* words: Even if the process stops after either file replacement, the same receipt survives.
TrimSafe == tail # Idle => Join(saved, tail) = Persisted
\* words: A scan can lag a concurrent receipt, never one saved before the scan or a mark already shown.
ScanSafe == scan # Idle => /\ before <= Join(scan, saved) /\ Join(scan, saved) <= Persisted
                           /\ (mark => before # 0)
Sound == mark => ready /\ Persisted # 0
NoLostUnread == (ready /\ Persisted = 0) => Counted
Inv == Typed /\ TrimSafe /\ ScanSafe /\ Sound

LEMMA InitSafe == Init => Inv
  BY SMT DEF Init, Inv, Typed, States, Idle, TrimSafe, ScanSafe, Sound, Join, Persisted
LEMMA StepSafe == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Inv, Typed, States, Idle, TrimSafe, ScanSafe, Sound, Join, Persisted, Next, Read, CatchUp,
             Checkpoint, Trim, Open, Glance, Restart, ReadLog, Refresh, vars
THEOREM AlwaysSafe == Spec => []Inv
  BY InitSafe, StepSafe, PTL DEF Spec
THEOREM AlwaysCountUnread == Spec => []NoLostUnread
<1>1. Inv => NoLostUnread
  BY DEF Inv, Sound, NoLostUnread, Counted
<1>2. QED BY AlwaysSafe, <1>1, PTL
THEOREM PreserveRead == Inv /\ [Next]_vars => Persisted' >= Persisted
  BY SMT DEF Inv, Typed, States, Idle, TrimSafe, Join, Persisted, Next, Read, CatchUp, Checkpoint, Trim,
             Open, Glance, Restart, ReadLog, Refresh, vars
THEOREM PreserveMark == Inv /\ [Next]_vars /\ mark /\ ready' => mark'
  BY SMT DEF Inv, Typed, States, Idle, ScanSafe, Join, Persisted, Next, Read, CatchUp, Checkpoint, Trim,
             Open, Glance, Restart, ReadLog, Refresh, vars
THEOREM RefreshExact == Inv /\ Refresh /\ before = Persisted => (Counted' <=> Persisted' = 0)
  BY SMT DEF Inv, Typed, States, Idle, ScanSafe, Join, Persisted, Refresh, Counted
====
