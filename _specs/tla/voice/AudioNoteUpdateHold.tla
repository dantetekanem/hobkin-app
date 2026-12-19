---- MODULE AudioNoteUpdateHold ----
\* models: ui/src/features/voice/audio-note.ts, ui/src/features/voice/audio-note-state.ts, ui/src/features/voice/speech-protection.ts, ui/src/lib/window-updates.ts
\* words: An app-controlled update cannot replace the window while it owns an audio capture, unsent draft, or retry copy.
EXTENDS TLAPS

\* One composer, main or durable. Other holds can only further defer the update.
\* Closing abstracts delayed native release. Event only distinguishes action coverage.
\* External forced unloads are not scheduled by WindowUpdates and aren't modeled.
VARIABLES cap, captureHold, draft, draftHold, pending, applying, event
capture == <<cap, captureHold>>
note == <<draft, draftHold>>
update == <<pending, applying>>
vars == <<capture, note, update, event>>

TypeOK == /\ cap \in {"idle", "opening", "admitted", "buffering", "recording", "closing"}
          /\ draft \in {"none", "ready", "sending"}
          /\ captureHold \in BOOLEAN /\ draftHold \in BOOLEAN /\ applying \in BOOLEAN
          /\ pending \in {"none", "reload", "restart"}
Ownership == /\ (cap # "idle") = captureHold
             /\ (draft # "none") = draftHold
WindowSafe == applying => (cap = "idle" /\ draft = "none")
ProvisionalSafe == cap \in {"opening", "buffering", "admitted", "recording"} => draft = "none"
Inv == TypeOK /\ Ownership /\ WindowSafe /\ ProvisionalSafe

Init == /\ cap = "idle" /\ captureHold = FALSE /\ draft = "none" /\ draftHold = FALSE
        /\ pending = "none" /\ applying = FALSE /\ event = "init"

\* code: ui/src/features/voice/audio-note.ts:226
\* words: The capture takes over protection of any earlier clips before the draft hold is released.
Begin == /\ ~applying /\ cap = "idle" /\ draft # "sending"
         /\ cap' = "opening" /\ captureHold' = TRUE /\ event' = "begin"
         /\ draft' = "none" /\ draftHold' = FALSE /\ UNCHANGED update

\* code: ui/src/features/voice/audio-note.ts:275
\* words: Guard confirmation and the first mic frame may arrive in either order.
Admit == /\ cap \in {"opening", "buffering"} /\ event' = "admit"
         /\ cap' = IF cap = "buffering" THEN "recording" ELSE "admitted"
         /\ UNCHANGED <<captureHold, note, update>>

\* code: ui/src/features/voice/audio-note.ts:196
FirstFrame == /\ cap \in {"opening", "admitted"} /\ event' = "frame"
              /\ cap' = IF cap = "admitted" THEN "recording" ELSE "buffering"
              /\ UNCHANGED <<captureHold, note, update>>

\* code: ui/src/features/voice/audio-note.ts:180
\* words: Publishing playable audio takes its own hold before capture release. A fast reload may already be queued.
KeepDraft == /\ cap = "recording" /\ cap' = "closing" /\ draft' = "ready" /\ draftHold' = TRUE
             /\ event' = "keep" /\ UNCHANGED <<captureHold, update>>

\* code: ui/src/features/voice/audio-note.ts:181
\* words: A cancelled take may restore earlier clips. Abstract their presence by either outcome.
Cancel == /\ cap \in {"opening", "admitted", "buffering", "recording"} /\ cap' = "closing"
          /\ draft' \in {"none", "ready"} /\ draftHold' = (draft' = "ready")
          /\ event' = "cancel" /\ UNCHANGED <<captureHold, update>>

\* code: ui/src/features/voice/speech-protection.ts:21
ReleaseCapture == /\ cap = "closing" /\ cap' = "idle" /\ captureHold' = FALSE /\ event' = "release"
                  /\ UNCHANGED <<note, update>>

\* code: ui/src/features/voice/audio-note-state.ts:89
Send == /\ draft = "ready" /\ draft' = "sending" /\ event' = "send"
        /\ UNCHANGED <<capture, draftHold, update>>

\* code: ui/src/features/voice/audio-note-state.ts:94
Refuse == /\ draft = "sending" /\ draft' = "ready" /\ event' = "refuse"
          /\ UNCHANGED <<capture, draftHold, update>>

\* code: ui/src/features/voice/audio-note-state.ts:99
SettleSend == /\ draft = "sending" /\ draft' = "none" /\ draftHold' = FALSE /\ event' = "settle"
              /\ UNCHANGED <<capture, update>>

\* code: ui/src/features/voice/audio-note.ts:336
Discard == /\ draft = "ready" /\ draft' = "none" /\ draftHold' = FALSE /\ event' = "discard"
           /\ UNCHANGED <<capture, update>>

\* code: ui/src/features/voice/audio-note.ts:344
ChangeHome == /\ ~applying /\ (cap # "idle" \/ draft # "none")
              /\ cap' = IF captureHold THEN "closing" ELSE "idle"
              /\ draft' = "none" /\ draftHold' = FALSE /\ event' = "home"
              /\ UNCHANGED <<captureHold, update>>

\* code: ui/src/lib/window-updates.ts:30
Queue == /\ ~applying /\ pending # "restart" /\ pending' \in {"restart", "reload"}
         /\ event' = "queue" /\ UNCHANGED <<capture, note, applying>>

\* code: ui/src/lib/window-updates.ts:43
Apply == /\ ~applying /\ ~captureHold /\ ~draftHold /\ pending # "none"
         /\ applying' = TRUE /\ pending' = "none" /\ event' = "apply" /\ UNCHANGED <<capture, note>>

Next == Begin \/ Admit \/ FirstFrame \/ KeepDraft \/ Cancel \/ ReleaseCapture \/ Send \/ Refuse
        \/ SettleSend \/ Discard \/ ChangeHome \/ Queue \/ Apply
Spec == Init /\ [][Next]_vars

LEMMA Initial == Init => Inv
BY SMT DEF Init, Inv, TypeOK, Ownership, WindowSafe, ProvisionalSafe

LEMMA Inductive == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE DEF Inv, TypeOK, Ownership, WindowSafe, ProvisionalSafe, vars, capture, note, update
<1>1. CASE Begin
  BY <1>1, SMT DEF Begin
<1>2. CASE Admit
  BY <1>2, SMT DEF Admit
<1>3. CASE FirstFrame
  BY <1>3, SMT DEF FirstFrame
<1>4. CASE KeepDraft
  BY <1>4, SMT DEF KeepDraft
<1>5. CASE Cancel
  BY <1>5, SMT DEF Cancel
<1>6. CASE ReleaseCapture
  BY <1>6, SMT DEF ReleaseCapture
<1>7. CASE Send
  BY <1>7, SMT DEF Send
<1>8. CASE Refuse
  BY <1>8, SMT DEF Refuse
<1>9. CASE SettleSend
  BY <1>9, SMT DEF SettleSend
<1>10. CASE Discard
  BY <1>10, SMT DEF Discard
<1>11. CASE ChangeHome
  BY <1>11, SMT DEF ChangeHome
<1>12. CASE Queue
  BY <1>12, SMT DEF Queue
<1>13. CASE Apply
  BY <1>13, SMT DEF Apply
<1>14. CASE UNCHANGED vars
  BY <1>14, SMT
<1>15. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14 DEF Next

THEOREM Spec => []Inv
BY Initial, Inductive, PTL DEF Spec
====
