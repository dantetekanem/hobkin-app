---- MODULE ScreenMirror ----
EXTENDS Naturals
\* models: ui/src/lib/host/mirror.ts
\* A3: bounded append-only host messages; frame and fallback callbacks are abstracted as Take.
CONSTANT Max
ASSUME Max = 2
VARIABLES host, screen, hidden
vars == <<host, screen, hidden>>
\* words: Both stores begin with the same empty message history.
Init == host = 0 /\ screen = 0 /\ hidden = FALSE
\* code: ui/src/lib/host/mirror.ts:69
\* words: Receiving a message advances the host even when the page is hidden.
Receive == /\ host \in {0, 1} /\ host' = (IF host = 0 THEN 1 ELSE 2) /\ UNCHANGED <<screen, hidden>>
\* code: ui/src/lib/host/mirror.ts:35
\* words: A visible pending frame or fallback takes the latest source snapshot.
Take == /\ ~hidden /\ screen # host /\ screen' = host /\ UNCHANGED <<host, hidden>>
\* code: ui/src/lib/host/mirror.ts:37
\* words: Hiding freezes the visible snapshot.
Hide == /\ ~hidden /\ hidden' = TRUE /\ UNCHANGED <<host, screen>>
\* code: ui/src/lib/host/mirror.ts:75
\* words: Showing a frame mirror takes the latest pending state immediately.
Show == /\ hidden /\ hidden' = FALSE /\ screen' = host /\ UNCHANGED host
Next == Receive \/ Take \/ Hide \/ Show
Spec == Init /\ [][Next]_vars
\* words: The visible history is always a prefix of the host history.
Prefix == /\ host \in {0, 1, 2} /\ screen \in {0, host} \cup (IF host = 2 THEN {1} ELSE {}) /\ hidden \in BOOLEAN
\* words: Hidden-to-hidden transitions never change the visible history.
HiddenStable == [][(hidden /\ hidden') => screen' = screen]_vars
THEOREM InitPrefix == Init => Prefix
BY DEF Init, Prefix
THEOREM StepPrefix == Prefix /\ Next => Prefix'
BY DEF Prefix, Next, Receive, Take, Hide, Show
THEOREM HiddenStep == Next => ((hidden /\ hidden') => screen' = screen)
BY DEF Next, Receive, Take, Hide, Show
====
