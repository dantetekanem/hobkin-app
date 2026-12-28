---- MODULE TellTimeline ----
\* models: packages/hobkin/src/cli/hobkins.mjs
\* models: ui/src/features/hobkins/conversation.ts
\* words: A message accepted at turn completion belongs to that turn, not the following one.
EXTENDS Naturals, TLAPS

\* One message, one recipient, two turns. The delivery lock serializes this message
\* with opening the next turn from the queue. A user can start a new turn separately.
\* Only committed reads of a retained conversation are modeled, not crashes mid-send.
VARIABLES active, phase, row, revision, visible
vars == <<active, phase, row, revision, visible>>
Init == /\ active = 1 /\ phase = "queued" /\ row = 0 /\ revision = FALSE /\ visible = FALSE

\* code: packages/hobkin/src/cli/hobkins.mjs:2089
Inject == /\ active = 1 /\ phase = "queued" /\ phase' = "sending"
          /\ UNCHANGED <<active, row, revision, visible>>

\* code: packages/hobkin/src/cli/hobkins.mjs:2097
Reject == /\ phase = "sending" /\ phase' = "deferred"
          /\ UNCHANGED <<active, row, revision, visible>>

\* Accepted mail leaves the queue and changes the refresh key in one commit.
\* code: packages/hobkin/src/cli/hobkins.mjs:2104
Commit == /\ phase = "sending" /\ phase' = "injected"
          /\ row' = 1 /\ revision' = TRUE /\ UNCHANGED <<active, visible>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1494
Finish == /\ active = 1 /\ active' = 0 /\ UNCHANGED <<phase, row, revision, visible>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1102
UserStarts == /\ active = 0 /\ phase \in {"sending", "injected"}
              /\ active' = 2 /\ UNCHANGED <<phase, row, revision, visible>>

\* Mail starting a fresh turn is already visible as its opening question.
\* code: packages/hobkin/src/cli/hobkins.mjs:2071
Open == /\ active = 0 /\ phase \in {"queued", "deferred"}
        /\ active' = 2 /\ phase' = "opening" /\ row' = 2 /\ UNCHANGED <<revision, visible>>

\* A new turn or a new mail ID makes a read eligible without an activity tick.
\* code: ui/src/features/hobkins/conversation.ts:74
Read == /\ (revision \/ phase = "opening") /\ visible' = (row # 0)
        /\ UNCHANGED <<active, phase, row, revision>>

Next == Inject \/ Reject \/ Commit \/ Finish \/ UserStarts \/ Open \/ Read
\* A connected, open page eventually gets a successful read of a changed key.
Spec == Init /\ [][Next]_vars /\ WF_vars(Read)
Appears == (row # 0) ~> visible
TypeOK == /\ active \in 0..2 /\ row \in 0..2 /\ revision \in BOOLEAN /\ visible \in BOOLEAN
          /\ phase \in {"queued", "sending", "deferred", "injected", "opening"}
RightTurn == /\ (row = 1 <=> phase = "injected") /\ (row = 2 <=> phase = "opening")
Refresh == /\ (revision <=> row = 1) /\ (visible => row # 0)
Safe == TypeOK /\ RightTurn /\ Refresh
Stable == row # 0 => row' = row
NoReplay == [][Stable]_vars

THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, TypeOK, RightTurn, Refresh
THEOREM Inductive == Safe /\ [Next]_vars => Safe' /\ Stable
BY SMT DEF Safe, TypeOK, RightTurn, Refresh, Stable, vars, Next, Inject, Reject, Commit,
           Finish, UserStarts, Open, Read
THEOREM AlwaysSafe == Spec => []Safe /\ NoReplay
BY PTL, Initial, Inductive DEF Spec, NoReplay
====
