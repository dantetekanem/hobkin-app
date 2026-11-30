------------------------- MODULE WorkSnapshot -------------------------
\* models: ui/src/lib/host/state.ts
VARIABLES known, event
\* words: Only the presence of a Work snapshot and the most recent input are tracked.
vars == <<known, event>>
\* words: Before a host frame there is no Work snapshot.
Init == /\ known = FALSE /\ event = "initial"
\* code: ui/src/lib/host/state.ts:152
\* words: A frame with Work supplies a snapshot.
Supply == /\ known' = TRUE /\ event' = "supply"
\* code: ui/src/lib/host/state.ts:152
\* words: An ordinary frame omitting Work leaves the snapshot alone.
Omit == /\ UNCHANGED known /\ event' = "omit"
\* code: ui/src/lib/host/state.ts:152
\* words: A frame explicitly removing Work clears it.
Remove == /\ known' = FALSE /\ event' = "remove"
\* code: ui/src/lib/host/state.ts:152
\* words: A reset without Work clears the previous snapshot.
Reset == /\ known' = FALSE /\ event' = "reset"
\* words: Only host observation changes the displayed snapshot.
Next == Supply \/ Omit \/ Remove \/ Reset
\* words: A reset or explicit removal never leaves an old Work snapshot marked present.
Safe == event \in {"initial", "remove", "reset"} => ~known
\* words: Start without a snapshot and observe host frames.
Spec == Init /\ [][Next]_vars
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe
THEOREM FrameSafety == Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Supply, Omit, Remove, Reset, vars
=============================================================================
