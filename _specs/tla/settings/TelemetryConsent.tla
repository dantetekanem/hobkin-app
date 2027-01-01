---- MODULE TelemetryConsent ----
\* models: packages/hobkin/src/cli/config.mjs, packages/hobkin/src/cli/telemetry/sender.mjs, packages/hobkin/src/cli/events.mjs
\* words: Telemetry stays local without an explicit yes, even with old credentials and an upload cursor.
EXTENDS TLAPS

\* Model one representative event and sequential consent decisions, not in-flight transport or retries.
\* pending means that the event lies beyond the cursor or is in a waiting batch.
VARIABLES answer, enrolled, cursor, local, pending, decision
\* code: packages/hobkin/src/cli/config.mjs:129
Enabled == answer = "yes"

\* words: A home can already have credentials and an upload cursor, but neither is an answer.
Init == /\ answer \in {"unset", "invalid"}
        /\ enrolled \in BOOLEAN
        /\ cursor \in BOOLEAN
        /\ local = "empty" /\ pending = FALSE /\ decision = "none"

\* code: packages/hobkin/src/cli/events.mjs:38
\* words: Recording does not require consent. Remember whether the event was recorded while sharing was off.
Record == /\ local = "empty"
          /\ local' = IF Enabled THEN "shareable" ELSE "private"
          /\ pending' = cursor
          /\ UNCHANGED <<answer, enrolled, cursor, decision>>

\* code: packages/hobkin/src/cli/telemetry/sender.mjs:271
\* words: A new yes starts fresh; a repeated yes preserves a valid pending batch.
OptIn == /\ answer' = "yes" /\ decision' = "none"
         /\ cursor' = (Enabled /\ cursor) /\ pending' = (Enabled /\ pending)
         /\ UNCHANGED <<enrolled, local>>

\* code: packages/hobkin/src/cli/telemetry/sender.mjs:273
\* words: Off discards only upload state, never the local record or credentials.
OptOut == /\ answer' = "no" /\ decision' = "none" /\ cursor' = FALSE /\ pending' = FALSE
          /\ UNCHANGED <<enrolled, local>>

\* code: packages/hobkin/src/cli/telemetry/sender.mjs:203
\* words: A disabled pass forgets stale upload state without sending anything.
DisabledPass == /\ ~Enabled /\ cursor' = FALSE /\ pending' = FALSE /\ decision' = "local"
                /\ UNCHANGED <<answer, enrolled, local>>

\* code: packages/hobkin/src/cli/telemetry/sender.mjs:191
\* words: Only an opted-in home may enroll for telemetry.
Enroll == /\ Enabled /\ ~enrolled /\ enrolled' = TRUE /\ decision' = "enroll"
          /\ UNCHANGED <<answer, cursor, local, pending>>

\* code: packages/hobkin/src/cli/telemetry/sender.mjs:208
\* words: The first pass with credentials starts at the current end of local history.
Begin == /\ Enabled /\ enrolled /\ ~cursor /\ cursor' = TRUE /\ pending' = FALSE
         /\ UNCHANGED <<answer, enrolled, local, decision>>

\* code: packages/hobkin/src/cli/telemetry/sender.mjs:224
\* words: A pass can send a pending event once enrolled with consent.
Upload == /\ Enabled /\ enrolled /\ cursor /\ pending
          /\ decision' = "upload" /\ pending' = FALSE
          /\ UNCHANGED <<answer, enrolled, cursor, local>>

Next == Record \/ OptIn \/ OptOut \/ DisabledPass \/ Enroll \/ Begin \/ Upload

TypeOK == /\ answer \in {"unset", "invalid", "yes", "no"}
          /\ enrolled \in BOOLEAN /\ cursor \in BOOLEAN /\ pending \in BOOLEAN
          /\ local \in {"empty", "private", "shareable"}
          /\ decision \in {"none", "local", "enroll", "upload"}

\* words: Every network decision requires a yes. Opt-in never revives an event recorded while off.
Safe == /\ decision \in {"enroll", "upload"} => Enabled
        /\ Enabled /\ pending => local = "shareable"
        /\ decision = "upload" => enrolled /\ local = "shareable"

THEOREM InitiallySafe == Init => TypeOK /\ Safe
BY SMT DEF Init, TypeOK, Safe, Enabled

THEOREM Preserved == TypeOK /\ Safe /\ Next => TypeOK' /\ Safe'
BY SMT DEF TypeOK, Safe, Next, Record, OptIn, OptOut, DisabledPass, Enroll, Begin, Upload, Enabled
====
