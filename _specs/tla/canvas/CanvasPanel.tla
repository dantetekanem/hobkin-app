---- MODULE CanvasPanel ----
EXTENDS TLAPS
\* models: host/src/canvases.ts, host/src/state-sync.ts, shared/protocol/canvas.ts, ui/src/features/canvas-panel/rules.ts

VARIABLES page, snapshot
vars == <<page, snapshot>>
Pages == {"local", "remote"}
States == Pages \cup {"closed"}

\* words: The host and connected window begin closed.
Init == page = "closed" /\ snapshot = page

\* code: host/src/canvases.ts:82
\* words: An admissible page replaces the host state and its delivered snapshot.
Show == \E p \in Pages : page' = p /\ snapshot' = p

\* code: host/src/canvases.ts:90
\* words: Closing replaces both states with the closed value.
Close == page' = "closed" /\ snapshot' = page'

\* code: host/src/state-sync.ts:339
\* words: A full state delivery copies the host's current value.
Connect == UNCHANGED page /\ snapshot' = page

\* code: host/src/canvases.ts:82
\* words: Rejected arguments leave both states unchanged.
Reject == UNCHANGED vars

\* words: These are completed operations, not in-flight transport events.
Next == Show \/ Close \/ Connect \/ Reject

\* words: A framed page has its own origin only if classified as local HTTP.
OwnOrigin(p) == p = "local"

\* words: Delivered state agrees with the host and never grants remote origin.
Safe == page \in States /\ snapshot = page /\ (OwnOrigin(snapshot) => page = "local")

THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe, OwnOrigin, States, Pages

THEOREM StepSafe == Safe /\ Next => Safe'
BY DEF Safe, Next, Show, Close, Connect, Reject, vars, OwnOrigin, States, Pages
====
