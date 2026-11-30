---- MODULE IntegrationSlice ----
\* models: ui/src/lib/host/state.ts, ui/src/integration/slice.ts
VARIABLES live, held
vars == <<live, held>>
\* words: A window begins disconnected with no held slice.
Init == /\ live = FALSE /\ held = "absent"
\* code: ui/src/integration/slice.ts:17
\* words: Connection status may change independently of held data.
Connection == /\ live' \in BOOLEAN /\ UNCHANGED held
\* code: ui/src/lib/host/state.ts:105
\* words: An incremental message without this key keeps the slice.
Keep == UNCHANGED vars
\* code: ui/src/lib/host/state.ts:105
\* words: A supplied slice replaces the prior value.
Replace == /\ held' = "value" /\ UNCHANGED live
\* code: ui/src/lib/host/state.ts:105
\* words: A reset without this key removes even a previously held value.
Reset == /\ held' = "absent" /\ UNCHANGED live
\* words: A connected window uses held data or unknown, never a sample.
Shown == IF ~live THEN "sample" ELSE IF held = "absent" THEN "unknown" ELSE held
Next == Connection \/ Keep \/ Replace \/ Reset
\* words: Display source follows the connection and presence of its own slice.
Safety == /\ live \in BOOLEAN
          /\ held \in {"absent", "value"}
          /\ (~live => Shown = "sample")
          /\ (live /\ held = "absent" => Shown = "unknown")
          /\ (live /\ held = "value" => Shown = "value")
THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety, Shown
THEOREM StepSafety == Safety /\ Next => Safety'
<1>1. Safety /\ Connection => Safety'
  BY DEF Safety, Connection, Shown
<1>2. Safety /\ Keep => Safety'
  BY DEF Safety, Keep, vars, Shown
<1>3. Safety /\ Replace => Safety'
  BY DEF Safety, Replace, Shown
<1>4. Safety /\ Reset => Safety'
  BY DEF Safety, Reset, Shown
<1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Next
THEOREM ResetSafety == Safety /\ Reset /\ live => Shown' = "unknown"
BY DEF Safety, Reset, Shown
====
