---- MODULE WorkStartSheet ----
\* models: host/src/work-control.ts, host/src/work-start-sheet.ts, host/src/confirm-sheet.ts, host/src/questions.ts, ui/src/features/questions/bridge.ts, src-tauri/src/lib.rs
\* words: One preview ticket, its exact Work snapshot and the private desktop answer. Dispatch means calling the director, not overriding its own gates.
EXTENDS Naturals, TLAPS
CONSTANTS Targets, Revisions, None
ASSUME Distinct == None \notin Revisions
VARIABLES phase, pinned, live, revision, frame, accepted, valid, prompts, dispatches, cancelled, refused
vars == <<phase, pinned, live, revision, frame, accepted, valid, prompts, dispatches, cancelled, refused>>

\* Each target includes home, owner, row, displayed fields and fingerprint. Each revision names a unique asking in one window.
TypeOK == /\ phase \in {"ticket", "sheet", "returning", "approved", "closed"}
          /\ pinned \in Targets /\ live \in Targets /\ revision \in Revisions
          /\ frame \in Revisions \cup {None} /\ accepted \in BOOLEAN /\ valid \in BOOLEAN
          /\ prompts \in 0..1 /\ dispatches \in 0..1 /\ cancelled \in BOOLEAN /\ refused \in BOOLEAN

\* code: host/src/work-control.ts:146
Init == /\ phase = "ticket" /\ pinned \in Targets /\ live = pinned /\ revision \in Revisions
        /\ frame = None /\ accepted = FALSE /\ valid = TRUE /\ prompts = 0 /\ dispatches = 0
        /\ cancelled = FALSE /\ refused = FALSE

\* code: host/src/confirm-sheet.ts:230
\* words: Consume the exact ticket once, with one eligible window and no other question.
Show == /\ phase = "ticket" /\ valid /\ live = pinned
        /\ phase' = "sheet" /\ prompts' = prompts + 1
        /\ UNCHANGED <<pinned, live, revision, frame, accepted, valid, dispatches, cancelled, refused>>

\* code: ui/src/features/questions/bridge.ts:107
\* words: Only the explicit trusted Start in the focused main view writes this frame to its child host (src-tauri/src/lib.rs:134).
PressStart == /\ phase = "sheet" /\ phase' = "returning" /\ frame' = revision
              /\ UNCHANGED <<pinned, live, revision, accepted, valid, prompts, dispatches, cancelled, refused>>

\* code: host/src/questions.ts:144
\* words: Only a matching private frame resolves this still-open question to Start.
Receive == /\ phase = "returning" /\ frame = revision
           /\ phase' = "approved" /\ accepted' = TRUE
           /\ UNCHANGED <<pinned, live, revision, frame, valid, prompts, dispatches, cancelled, refused>>

\* code: host/src/work-control.ts:161
\* words: The observed target can change even between receiving an answer and running the final guard.
Change == /\ phase # "closed" /\ live = pinned /\ live' \in Targets \ {pinned}
          /\ UNCHANGED <<phase, pinned, revision, frame, accepted, valid, prompts, dispatches, cancelled, refused>>

\* code: host/src/work-control.ts:156
\* words: Ticket expiry, request abort or loss of the pinned window invalidates the handoff.
Invalidate == /\ phase # "closed" /\ valid /\ valid' = FALSE
              /\ UNCHANGED <<phase, pinned, live, revision, frame, accepted, prompts, dispatches, cancelled, refused>>

\* code: host/src/work-control.ts:177
\* words: Missing sheet, Cancel, dismissal, timeout, a failed handoff or a rejected guard closes the request without dispatch.
Cancel == /\ phase # "closed" /\ phase' = "closed" /\ cancelled' = TRUE
          /\ UNCHANGED <<pinned, live, revision, frame, accepted, valid, prompts, dispatches, refused>>

\* code: host/src/questions.ts:209
\* words: Ordinary answers, wrong revisions and replays cannot create a frame, redisplay a ticket or dispatch. Record the attempt for coverage.
Refuse == /\ refused' = TRUE
          /\ UNCHANGED <<phase, pinned, live, revision, frame, accepted, valid, prompts, dispatches, cancelled>>

\* code: host/src/work-control.ts:191
Dispatch == /\ phase = "approved" /\ valid /\ live = pinned
            /\ phase' = "closed" /\ dispatches' = dispatches + 1
            /\ UNCHANGED <<pinned, live, revision, frame, accepted, valid, prompts, cancelled, refused>>

Next == Show \/ PressStart \/ Receive \/ Change \/ Invalidate \/ Cancel \/ Refuse \/ Dispatch
Spec == Init /\ [][Next]_vars

\* words: A ticket can prompt and dispatch at most once. A dispatch requires the exact trusted frame and current target, never cancellation.
Safe == /\ prompts \in 0..1 /\ dispatches \in 0..1
        /\ (dispatches = 1 => prompts = 1 /\ accepted /\ frame = revision /\ valid /\ live = pinned /\ ~cancelled)
Inv == /\ TypeOK /\ Safe
       /\ (phase # "closed" => dispatches = 0 /\ ~cancelled)
       /\ (phase = "ticket" => prompts = 0)
       /\ (phase \in {"sheet", "returning", "approved"} => prompts = 1)
       /\ (phase = "approved" => accepted /\ frame = revision)
       /\ (phase = "returning" => frame = revision)
       /\ (phase \in {"ticket", "sheet"} => frame = None /\ ~accepted)

LEMMA Initially == Init => Inv
  BY DEF Init, Inv, TypeOK, Safe
LEMMA Preserved == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Show
  BY <1>1 DEF Show, Inv, TypeOK, Safe
<1>2. CASE PressStart
  BY <1>2 DEF PressStart, Inv, TypeOK, Safe
<1>3. CASE Receive
  BY <1>3 DEF Receive, Inv, TypeOK, Safe
<1>4. CASE Change
  BY <1>4 DEF Change, Inv, TypeOK, Safe
<1>5. CASE Invalidate
  BY <1>5 DEF Invalidate, Inv, TypeOK, Safe
<1>6. CASE Cancel
  BY <1>6 DEF Cancel, Inv, TypeOK, Safe
<1>7. CASE Refuse
  BY <1>7 DEF Refuse, Inv, TypeOK, Safe
<1>8. CASE Dispatch
  BY <1>8 DEF Dispatch, Inv, TypeOK, Safe
<1>9. CASE UNCHANGED vars
  BY <1>9 DEF vars, Inv, TypeOK, Safe
<1>10. QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9 DEF Next
THEOREM AlwaysSafe == Spec => []Safe
<1>1. Inv => Safe BY DEF Inv
<1>2. QED BY Initially, Preserved, <1>1, PTL DEF Spec
====
