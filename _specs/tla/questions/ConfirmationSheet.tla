---- MODULE ConfirmationSheet ----
\* models: host/src/confirm-sheet.ts, host/src/questions.ts, host/src/finished-action-control.ts, host/src/work-control.ts, host/src/integration-control.ts, ui/src/features/questions/bridge.ts
\* words: One shared trusted in-app confirmation slot across all host callers. Never duplicates prompts, never clobbers an ordinary question, and fails closed without any native OS fallback.
EXTENDS Naturals, TLAPS
CONSTANTS Callers, Targets, None
ASSUME DistinctNone == None \notin Callers
VARIABLES phase, active, ordinary, windows, pipeOpen, pinned, live, frame, completed, cancelled, refused
vars == <<phase, active, ordinary, windows, pipeOpen, pinned, live, frame, completed, cancelled, refused>>

TypeOK ==
  /\ phase \in [Callers -> {"idle", "sheet", "returning", "approved", "done"}]
  /\ active \in Callers \cup {None}
  /\ ordinary \in BOOLEAN
  /\ windows \in 0..2
  /\ pipeOpen \in BOOLEAN
  /\ pinned \in [Callers -> Targets]
  /\ live \in [Callers -> Targets]
  /\ frame \in Callers \cup {None}
  /\ completed \in [Callers -> 0..1]
  /\ cancelled \in BOOLEAN
  /\ refused \in BOOLEAN

\* code: host/src/confirm-sheet.ts:202
Init ==
  /\ phase = [c \in Callers |-> "idle"]
  /\ active = None
  /\ ordinary = FALSE
  /\ windows = 1
  /\ pipeOpen = TRUE
  /\ pinned \in [Callers -> Targets]
  /\ live = pinned
  /\ frame = None
  /\ completed = [c \in Callers |-> 0]
  /\ cancelled = FALSE
  /\ refused = FALSE

\* code: host/src/questions.ts:121
\* words: An ordinary QuestionSheet prompt (such as Fincol) opens only when no confirmation is active.
OpenOrdinary ==
  /\ ~ordinary /\ active = None
  /\ ordinary' = TRUE
  /\ UNCHANGED <<phase, active, windows, pipeOpen, pinned, live, frame, completed, cancelled, refused>>

\* code: host/src/questions.ts:185
\* words: Answering or deferring an ordinary question frees the sheet.
CloseOrdinary ==
  /\ ordinary /\ active = None
  /\ ordinary' = FALSE
  /\ UNCHANGED <<phase, active, windows, pipeOpen, pinned, live, frame, completed, cancelled, refused>>

\* code: host/src/confirm-sheet.ts:219
\* words: A caller acquires the single confirmation slot only with one desktop window, a live pipe, no ordinary question, and a matching target.
Show(c) ==
  /\ c \in Callers
  /\ phase[c] = "idle" /\ completed[c] = 0
  /\ active = None /\ ~ordinary /\ windows = 1 /\ pipeOpen /\ live[c] = pinned[c]
  /\ active' = c
  /\ phase' = [phase EXCEPT ![c] = "sheet"]
  /\ frame' = None
  /\ UNCHANGED <<ordinary, windows, pipeOpen, pinned, live, completed, cancelled, refused>>

\* code: ui/src/features/questions/bridge.ts:107
\* words: Only a trusted human gesture in the focused main window writes the private pipe frame for the active confirmation.
PressApprove(c) ==
  /\ c \in Callers
  /\ active = c /\ phase[c] = "sheet" /\ windows = 1 /\ pipeOpen
  /\ phase' = [phase EXCEPT ![c] = "returning"]
  /\ frame' = c
  /\ UNCHANGED <<active, ordinary, windows, pipeOpen, pinned, live, completed, cancelled, refused>>

\* code: host/src/confirm-sheet.ts:212
\* words: The host accepts approval only from the matching private pipe frame on the still-pinned single desktop window.
Receive(c) ==
  /\ c \in Callers
  /\ active = c /\ phase[c] = "returning" /\ frame = c /\ windows = 1 /\ pipeOpen
  /\ phase' = [phase EXCEPT ![c] = "approved"]
  /\ UNCHANGED <<active, ordinary, windows, pipeOpen, pinned, live, frame, completed, cancelled, refused>>

\* code: host/src/finished-action-control.ts:156
\* words: Final target verification must still match after trusted approval before issuing a handoff or applying the change.
Commit(c) ==
  /\ c \in Callers
  /\ active = c /\ phase[c] = "approved" /\ frame = c /\ windows = 1 /\ pipeOpen /\ live[c] = pinned[c]
  /\ phase' = [phase EXCEPT ![c] = "done"]
  /\ completed' = [completed EXCEPT ![c] = 1]
  /\ active' = None
  /\ frame' = None
  /\ UNCHANGED <<ordinary, windows, pipeOpen, pinned, live, cancelled, refused>>

\* code: host/src/confirm-sheet.ts:240
\* words: Cancel, dismissal, idle timeout, abort, or a stale post-approval recheck releases the slot without committing.
Cancel(c) ==
  /\ c \in Callers
  /\ active = c /\ phase[c] \in {"sheet", "returning", "approved"}
  /\ phase' = [phase EXCEPT ![c] = "idle"]
  /\ active' = None
  /\ frame' = None
  /\ cancelled' = TRUE
  /\ UNCHANGED <<ordinary, windows, pipeOpen, pinned, live, completed, refused>>

\* code: host/src/confirm-sheet.ts:248
\* words: Losing the single desktop window or opening a second UI seat cancels any active confirmation without replay.
ChangeWindows(w) ==
  /\ w \in 0..2 /\ w # windows
  /\ windows' = w
  /\ IF active # None /\ w # 1
     THEN /\ phase' = [phase EXCEPT ![active] = "idle"]
          /\ active' = None
          /\ frame' = None
     ELSE UNCHANGED <<phase, active, frame>>
  /\ UNCHANGED <<ordinary, pipeOpen, pinned, live, completed, cancelled, refused>>

\* code: host/src/confirm-sheet.ts:211
\* words: Closing the private parent pipe cancels any active confirmation and prevents future approvals without native fallback.
ClosePipe ==
  /\ pipeOpen
  /\ pipeOpen' = FALSE
  /\ IF active # None
     THEN /\ phase' = [phase EXCEPT ![active] = "idle"]
          /\ active' = None
          /\ frame' = None
     ELSE UNCHANGED <<phase, active, frame>>
  /\ UNCHANGED <<ordinary, windows, pinned, live, completed, cancelled, refused>>

\* code: host/src/finished-action-control.ts:157
\* words: The underlying item or projection can change while waiting for confirmation; a committed caller's historical target stays pinned.
MutateTarget(c) ==
  /\ c \in Callers /\ completed[c] = 0 /\ live[c] = pinned[c]
  /\ \E t \in Targets \ {pinned[c]} : live' = [live EXCEPT ![c] = t]
  /\ UNCHANGED <<phase, active, ordinary, windows, pipeOpen, pinned, frame, completed, cancelled, refused>>

\* code: host/src/questions.ts:209
\* words: Busy/unavailable callers, headless requests, and ordinary WebSocket or CLI answer attempts fail closed with zero native fallback.
Refuse ==
  /\ (~pipeOpen \/ windows # 1 \/ ordinary \/ active # None)
  /\ refused' = TRUE
  /\ UNCHANGED <<phase, active, ordinary, windows, pipeOpen, pinned, live, frame, completed, cancelled>>

Next ==
  \/ OpenOrdinary
  \/ CloseOrdinary
  \/ ClosePipe
  \/ Refuse
  \/ \E w \in 0..2 : ChangeWindows(w)
  \/ \E c \in Callers : Show(c) \/ PressApprove(c) \/ Receive(c) \/ Commit(c) \/ Cancel(c) \/ MutateTarget(c)

Spec == Init /\ [][Next]_vars

\* words: At most one confirmation is active, never overlapping an ordinary question, only on one live desktop window with an open pipe, and every commit matches its exact pinned target.
Safe ==
  /\ \A c \in Callers : phase[c] \in {"sheet", "returning", "approved"} => active = c
  /\ active # None => ~ordinary /\ windows = 1 /\ pipeOpen
  /\ \A c \in Callers : completed[c] = 1 => phase[c] = "done" /\ live[c] = pinned[c]

Inv ==
  /\ TypeOK
  /\ Safe
  /\ active = None => frame = None
  /\ active # None => phase[active] \in {"sheet", "returning", "approved"} /\ completed[active] = 0
  /\ \A c \in Callers : phase[c] = "sheet" => frame = None
  /\ \A c \in Callers : phase[c] \in {"returning", "approved"} => frame = c
  /\ \A c \in Callers : phase[c] = "done" <=> completed[c] = 1

LEMMA Initially == Init => Inv
  BY DEF Init, Inv, TypeOK, Safe

LEMMA Preserved == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE OpenOrdinary
  BY <1>1 DEF OpenOrdinary, Inv, TypeOK, Safe
<1>2. CASE CloseOrdinary
  BY <1>2 DEF CloseOrdinary, Inv, TypeOK, Safe
<1>3. CASE ClosePipe
  BY <1>3, DistinctNone DEF ClosePipe, Inv, TypeOK, Safe
<1>4. CASE Refuse
  BY <1>4 DEF Refuse, Inv, TypeOK, Safe
<1>5. CASE \E w \in 0..2 : ChangeWindows(w)
  BY <1>5, DistinctNone DEF ChangeWindows, Inv, TypeOK, Safe
<1>6. CASE \E c \in Callers : Show(c)
  BY <1>6, DistinctNone DEF Show, Inv, TypeOK, Safe
<1>7. CASE \E c \in Callers : PressApprove(c)
  BY <1>7, DistinctNone DEF PressApprove, Inv, TypeOK, Safe
<1>8. CASE \E c \in Callers : Receive(c)
  BY <1>8, DistinctNone DEF Receive, Inv, TypeOK, Safe
<1>9. CASE \E c \in Callers : Commit(c)
  BY <1>9, DistinctNone DEF Commit, Inv, TypeOK, Safe
<1>10. CASE \E c \in Callers : Cancel(c)
  BY <1>10, DistinctNone DEF Cancel, Inv, TypeOK, Safe
<1>11. CASE \E c \in Callers : MutateTarget(c)
  BY <1>11 DEF MutateTarget, Inv, TypeOK, Safe
<1>12. CASE UNCHANGED vars
  BY <1>12 DEF vars, Inv, TypeOK, Safe
<1>13. QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
<1>1. Inv => Safe BY DEF Inv
<1>2. QED BY Initially, Preserved, <1>1, PTL DEF Spec
====
