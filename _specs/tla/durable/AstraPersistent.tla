---- MODULE AstraPersistent ----
\* models: packages/hobkin/src/cli/astra-persistent-extension.mjs
\* words: A local Pi chat may change its next Astra mode while a call is in flight. Only a new prompt resets the task clock.
EXTENDS TLAPS

\* Abstract one active prompt, not arbitrary time values or message bodies. Each history bit
\* represents a completed, still-addressable replay anchor for the corresponding provider.
Modes == {"fixed", "api", "codex"}
VARIABLES selected, flight, window, apiSaved, codexSaved, effort, hostedClock, reminder, replay
vars == <<selected, flight, window, apiSaved, codexSaved, effort, hostedClock, reminder, replay>>
wire == <<effort, hostedClock, reminder, replay>>
Empty == <<"none", FALSE, FALSE, "none">>

Init == /\ selected = "fixed" /\ flight = "idle" /\ window = "waiting"
        /\ apiSaved = FALSE /\ codexSaved = FALSE
        /\ effort = "none" /\ hostedClock = FALSE /\ reminder = FALSE /\ replay = "none"

\* A live switch does not rewrite an in-flight request or change its destination for replay.
\* code: packages/hobkin/src/cli/harnesses.mjs:452
Select == /\ selected' \in Modes /\ selected' # selected
          /\ UNCHANGED <<flight, window, apiSaved, codexSaved, wire>>

\* code: packages/hobkin/src/cli/astra-persistent-extension.mjs:93
NewPrompt == /\ flight = "idle" /\ window' = "fresh"
             /\ apiSaved' = FALSE /\ codexSaved' = FALSE
             /\ UNCHANGED <<selected, flight, wire>>

\* First call, tool follow-up, steering and retry all use the same admission test.
\* code: packages/hobkin/src/cli/astra-persistent-extension.mjs:105
Dispatch == /\ flight = "idle" /\ window # "waiting"
            /\ selected = "fixed" \/ window # "expired"
            /\ window' = IF selected = "fixed" THEN window ELSE "open"
            /\ flight' = selected
            /\ effort' = CASE selected = "api" -> "none"
                              [] selected = "codex" -> "disabled"
                              [] OTHER -> "fixed"
            /\ hostedClock' = (selected = "api")
            /\ reminder' = (selected = "codex")
            /\ replay' = IF selected = "api" /\ apiSaved THEN "api"
                         ELSE IF selected = "codex" /\ codexSaved THEN "codex" ELSE "none"
            /\ UNCHANGED <<selected, apiSaved, codexSaved>>

\* A failed/aborted response contributes no items. Success is attributed to the routed call.
\* code: packages/hobkin/src/cli/astra-persistent-extension.mjs:127
Finish == /\ flight # "idle" /\ flight' = "idle"
          /\ effort' = "none" /\ hostedClock' = FALSE /\ reminder' = FALSE /\ replay' = "none"
          /\ \E ok \in BOOLEAN :
               /\ apiSaved' = (apiSaved \/ (ok /\ flight = "api"))
               /\ codexSaved' = (codexSaved \/ (ok /\ flight = "codex"))
          /\ UNCHANGED <<selected, window>>

\* Time may pass during a call or a tool wait; expiry blocks the next Persistent request.
\* code: packages/hobkin/src/cli/astra-persistent-extension.mjs:104
Expire == /\ window = "open" /\ window' = "expired"
          /\ UNCHANGED <<selected, flight, apiSaved, codexSaved, wire>>

Next == Select \/ NewPrompt \/ Dispatch \/ Finish \/ Expire
Spec == Init /\ [][Next]_vars

TypeOK == /\ selected \in Modes /\ flight \in Modes \cup {"idle"}
          /\ window \in {"waiting", "fresh", "open", "expired"}
          /\ apiSaved \in BOOLEAN /\ codexSaved \in BOOLEAN
          /\ effort \in {"none", "fixed", "disabled"} /\ replay \in {"none", "api", "codex"}
          /\ hostedClock \in BOOLEAN /\ reminder \in BOOLEAN

ProviderIsolation ==
  /\ (flight = "idle" => wire = Empty)
  /\ (flight = "fixed" => wire = <<"fixed", FALSE, FALSE, "none">>)
  /\ (flight = "api" => wire = <<"none", TRUE, FALSE, IF apiSaved THEN "api" ELSE "none">>)
  /\ (flight = "codex" => wire = <<"disabled", FALSE, TRUE, IF codexSaved THEN "codex" ELSE "none">>)
OneWindow == (apiSaved \/ codexSaved \/ flight \in {"api", "codex"}) => window \in {"open", "expired"}
Safe == TypeOK /\ ProviderIsolation /\ OneWindow
DeadlineStep == window = "expired" /\ ~NewPrompt =>
                /\ window' = "expired"
                /\ (flight = "idle" => flight' \notin {"api", "codex"})
NoRenewal == [][DeadlineStep]_vars

THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, TypeOK, ProviderIsolation, OneWindow, Modes, wire, Empty
THEOREM Inductive == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, TypeOK, ProviderIsolation, OneWindow, Modes, wire, Empty, vars,
           Next, Select, NewPrompt, Dispatch, Finish, Expire
THEOREM Deadline == Safe /\ [Next]_vars => DeadlineStep
BY SMT DEF Safe, TypeOK, Modes, vars, Next, Select, NewPrompt, Dispatch, Finish, Expire, DeadlineStep
THEOREM AlwaysSafe == Spec => []Safe /\ NoRenewal
BY PTL, Initial, Inductive, Deadline DEF Spec, NoRenewal
====
