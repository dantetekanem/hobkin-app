---- MODULE ReportReadProjection ----
\* models: packages/hobkin/src/cli/telemetry.mjs, ui/src/features/reports/report.ts, ui/src/features/reports/store.ts
EXTENDS TLC
VARIABLES persisted, mark
vars == <<persisted, mark>>
States == {"unread", "caught-up", "read"}
\* words: A fresh report has neither a durable state nor a window read mark.
Init == persisted = "unread" /\ mark = FALSE
\* code: packages/hobkin/src/cli/telemetry.mjs:80
\* words: A sustained read records the highest durable state.
Read == persisted' = "read" /\ UNCHANGED mark
\* code: packages/hobkin/src/cli/telemetry.mjs:36
\* words: A glance does not change durable classification.
Glance == UNCHANGED vars
\* code: packages/hobkin/src/cli/telemetry.mjs:81
\* words: Catch-up covers an unread report but does not replace a real read.
CatchUp == /\ persisted' = (IF persisted = "unread" THEN "caught-up" ELSE persisted)
           /\ UNCHANGED mark
\* code: ui/src/features/reports/store.ts:190
\* words: A same-home snapshot clears the unread mark for either durable state and preserves local read marks.
Refresh == mark' = (mark \/ persisted # "unread") /\ UNCHANGED persisted
\* code: ui/src/features/reports/inbox.ts:69
\* words: Local opening clears the mark before durable read recording.
Open == mark' = TRUE /\ UNCHANGED persisted
\* words: Durable and local events can interleave.
Next == Read \/ Glance \/ CatchUp \/ Refresh \/ Open
\* words: Both projections use known states.
Typed == persisted \in States /\ mark \in BOOLEAN
\* words: A durable real read never downgrades within this retained log.
Durable == persisted = "read" => persisted' = "read"
\* words: A local read never reappears as unread within the same home and retained inventory.
Local == mark => mark'
\* words: The projections start fresh and follow their events.
Spec == Init /\ [][Next]_vars
THEOREM InitTyped == Init => Typed
BY DEF Init, Typed, States
THEOREM StepTyped == Typed /\ [Next]_vars => Typed'
BY DEF Typed, Next, Read, Glance, CatchUp, Refresh, Open, vars, States
THEOREM PreserveRead == [Next]_vars => Durable
BY DEF Next, Read, Glance, CatchUp, Refresh, Open, vars, Durable
THEOREM PreserveMark == [Next]_vars => Local
BY DEF Next, Read, Glance, CatchUp, Refresh, Open, vars, Local
THEOREM RefreshClears == Refresh /\ persisted # "unread" => mark'
BY DEF Refresh
====
