---- MODULE IntegrationSlice ----
\* models: ui/src/lib/host/state.ts, ui/src/integration/slice.ts, ui/src/features/integrations/source.ts
VARIABLES live, held, reading
vars == <<live, held, reading>>
\* words: A window begins disconnected with no held slice or server reading.
Init == /\ live = FALSE /\ held = "absent" /\ reading = "none"
\* code: ui/src/integration/slice.ts:17
\* words: Connection status may change independently of held data and server readings.
Connection == /\ live' \in BOOLEAN /\ UNCHANGED <<held, reading>>
\* code: ui/src/lib/host/state.ts:105
\* words: An incremental message without this key keeps the slice.
Keep == UNCHANGED vars
\* code: ui/src/lib/host/state.ts:105
\* words: A supplied slice replaces the prior value.
Replace == /\ held' = "value" /\ UNCHANGED <<live, reading>>
\* code: ui/src/lib/host/state.ts:105
\* words: A reset without this key removes even a previously held value.
Reset == /\ held' = "absent" /\ UNCHANGED <<live, reading>>
\* code: ui/src/features/integrations/source.ts:8
\* words: The configured server reading may change independently of the integration slice.
Read == /\ reading' \in {"none", "empty", "servers"}
        /\ UNCHANGED <<live, held>>
\* words: A connected window uses held data or unknown, never a sample.
Shown == IF ~live THEN "sample" ELSE IF held = "absent" THEN "unknown" ELSE held
\* words: The neighboring IntegrationDisplay model's display function with the same connection flag.
ServerShown == IF live THEN reading ELSE "sample"
Next == Connection \/ Keep \/ Replace \/ Reset \/ Read
\* words: Display source follows the connection and presence of its own slice.
Safety == /\ live \in BOOLEAN
          /\ held \in {"absent", "value"}
          /\ reading \in {"none", "empty", "servers"}
          /\ (~live => Shown = "sample")
          /\ (live /\ held = "absent" => Shown = "unknown")
          /\ (live /\ held = "value" => Shown = "value")
          /\ (live => ServerShown # "sample")
          /\ (~live => ServerShown = "sample")
          /\ ((Shown = "sample") <=> (ServerShown = "sample"))
THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety, Shown, ServerShown
THEOREM StepSafety == Safety /\ Next => Safety'
<1>1. Safety /\ Connection => Safety'
  BY DEF Safety, Connection, Shown, ServerShown
<1>2. Safety /\ Keep => Safety'
  BY DEF Safety, Keep, vars, Shown, ServerShown
<1>3. Safety /\ Replace => Safety'
  BY DEF Safety, Replace, Shown, ServerShown
<1>4. Safety /\ Reset => Safety'
  BY DEF Safety, Reset, Shown, ServerShown
<1>5. Safety /\ Read => Safety'
  BY DEF Safety, Read, Shown, ServerShown
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next
THEOREM ResetSafety == Safety /\ Reset /\ live => Shown' = "unknown"
BY DEF Safety, Reset, Shown

\* words: An incremental update to another slice cannot erase the GitHub observation.
THEOREM GitHubKeep == Safety /\ Keep /\ live /\ held = "value" => Shown' = "value"
BY DEF Safety, Keep, vars, Shown

\* words: Supplying the GitHub slice replaces the absent observation even while connected.
THEOREM GitHubReplace == Safety /\ Replace /\ live => Shown' = "value"
BY DEF Safety, Replace, Shown
====
