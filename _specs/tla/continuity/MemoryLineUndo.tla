---- MODULE MemoryLineUndo ----
VARIABLES phase, sends
\* models: ui/src/features/memory/actions.ts

\* words: An untouched notice has not sent an undo.
Init == phase = "idle" /\ sends = 0
\* code: ui/src/features/memory/actions.ts:248
\* words: First click records sending before calling the host.
Click == phase = "idle" /\ phase' = "sending" /\ sends' = 1
\* words: The host completes successfully or refuses.
Reply == phase = "sending" /\ phase' \in {"undone", "refused"} /\ UNCHANGED sends
\* words: Subsequent clicks do not send again.
Repeat == phase # "idle" /\ UNCHANGED <<phase,sends>>
Next == Click \/ Reply \/ Repeat
\* words: Each change ID can send at most once within a store lifetime.
Once == sends = IF phase = "idle" THEN 0 ELSE 1
THEOREM InitiallyOnce == Init => Once
BY DEF Init, Once
THEOREM NextOnce == Once /\ Next => Once'
BY DEF Once, Next, Click, Reply, Repeat
====
