---- MODULE HostReconnect ----
EXTENDS TLAPS
\* models: ui/src/lib/host/connection.ts, ui/src/lib/host/state.ts
VARIABLES phase, shown, ready, held, supportsGitHub
vars == <<phase, shown, ready, held, supportsGitHub>>
\* words: A previously connected view is visible before the restart.
Init == /\ phase = "old" /\ shown = "old" /\ ready = TRUE /\ held = "old"
        /\ supportsGitHub \in BOOLEAN
\* code: ui/src/lib/host/connection.ts:92
\* words: Losing the socket preserves the last displayed view.
Lose == phase = "old" /\ phase' = "lost" /\ UNCHANGED <<shown, ready, held, supportsGitHub>>
\* code: ui/src/lib/host/state.ts:183
\* words: A new hello opens a connection without replacing the view yet.
Hello == phase = "lost" /\ phase' = "hello" /\ ready' = FALSE /\ UNCHANGED <<shown, held, supportsGitHub>>
\* code: ui/src/lib/host/state.ts:110
\* words: The new host's reset replaces the entire displayed view.
Reset == /\ phase = "hello" /\ phase' = "current" /\ shown' = "current" /\ ready' = TRUE
         /\ held' = IF supportsGitHub THEN "current" ELSE "absent"
         /\ UNCHANGED supportsGitHub
\* words: The bounded restart progresses through loss, hello and reset.
Next == Lose \/ Hello \/ Reset
Spec == Init /\ [][Next]_vars
\* words: The old view remains until a reset supplies the current view.
Coherent == /\ phase \in {"old", "lost", "hello", "current"}
            /\ shown = IF phase = "current" THEN "current" ELSE "old"
            /\ ready = (phase # "hello")
            /\ supportsGitHub \in BOOLEAN
            /\ held = IF phase # "current" THEN "old" ELSE IF supportsGitHub THEN "current" ELSE "absent"
THEOREM Initial == Init => Coherent
BY DEF Init, Coherent
THEOREM Preserve == Coherent /\ [Next]_vars => Coherent'
BY DEF Coherent, Next, Lose, Hello, Reset, vars

\* words: The reset that replaces the host view also replaces or removes its GitHub slice.
THEOREM GitHubReset == Coherent /\ Reset =>
  /\ shown' = "current" /\ held' # "old"
  /\ (~supportsGitHub => held' = "absent")
BY DEF Coherent, Reset
====
