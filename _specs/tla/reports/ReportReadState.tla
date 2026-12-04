---- MODULE ReportReadState ----
EXTENDS TLAPS
\* models: packages/hobkin/src/cli/telemetry.mjs
VARIABLES state, opened

\* words: A new report has not been opened or covered.
Init == state = "unread" /\ opened = FALSE

\* code: packages/hobkin/src/cli/telemetry.mjs:77
\* words: An actual read takes precedence over any coverage receipt.
Read == /\ state' = "read" /\ opened' = TRUE

\* code: packages/hobkin/src/cli/telemetry.mjs:77
\* words: A saved coverage receipt changes only an unread report.
Cover == /\ state' = IF state = "unread" THEN "caught-up" ELSE state
         /\ UNCHANGED opened

\* code: packages/hobkin/src/cli/telemetry.mjs:37
\* words: A brief glance does not count as a read.
Glance == UNCHANGED <<state, opened>>

\* words: Receipt order is arbitrary.
Next == Read \/ Cover \/ Glance

\* words: Coverage alone never counts as a read and an actual read stays read.
Safe == (state = "read") <=> opened

THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe

THEOREM Preserved == Safe /\ Next => Safe'
BY DEF Safe, Next, Read, Cover, Glance
====
