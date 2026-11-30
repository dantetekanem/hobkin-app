---- MODULE HostReconnect ----
EXTENDS TLAPS
\* models: ui/src/lib/host/connection.ts, ui/src/lib/host/state.ts
VARIABLES phase, shown, ready
vars == <<phase, shown, ready>>
\* words: A previously connected view is visible before the restart.
Init == phase = "old" /\ shown = "old" /\ ready = TRUE
\* code: ui/src/lib/host/connection.ts:92
\* words: Losing the socket preserves the last displayed view.
Lose == phase = "old" /\ phase' = "lost" /\ UNCHANGED <<shown, ready>>
\* code: ui/src/lib/host/state.ts:183
\* words: A new hello opens a connection without replacing the view yet.
Hello == phase = "lost" /\ phase' = "hello" /\ UNCHANGED shown /\ ready' = FALSE
\* code: ui/src/lib/host/state.ts:110
\* words: The new host's reset replaces the entire displayed view.
Reset == phase = "hello" /\ phase' = "current" /\ shown' = "current" /\ ready' = TRUE
\* words: The bounded restart progresses through loss, hello and reset.
Next == Lose \/ Hello \/ Reset
Spec == Init /\ [][Next]_vars
\* words: The old view remains until a reset supplies the current view.
Coherent == /\ phase \in {"old", "lost", "hello", "current"}
            /\ shown = IF phase = "current" THEN "current" ELSE "old"
            /\ ready = (phase # "hello")
THEOREM Initial == Init => Coherent
BY DEF Init, Coherent
THEOREM Preserve == Coherent /\ [Next]_vars => Coherent'
BY DEF Coherent, Next, Lose, Hello, Reset, vars
====
