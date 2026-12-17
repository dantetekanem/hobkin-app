-------------------------- MODULE SpeechUpdateHold --------------------------
\* models: ui/src/lib/window-updates.ts, ui/src/features/voice/speech-protection.ts, ui/src/features/voice/dictation.ts, host/src/speech-hold.ts, src-tauri/src/speech_updates.rs
\* words: A window owns capture before permission, and releases an update only after final delivery, retry or explicit discard is settled.
EXTENDS TLAPS

VARIABLES phase, nativeHeld, hostHeld, hostReplacing, installer, draft, pending, windowReplacing, retried
vars == <<phase, nativeHeld, hostHeld, hostReplacing, installer, draft, pending, windowReplacing, retried>>
Busy == phase \in {"recording", "processing", "retry"}
Held == phase \in {"opening", "recording", "processing", "retry", "closing"}
TypeOK == /\ phase \in {"idle", "opening", "recording", "processing", "retry", "closing", "done"}
          /\ nativeHeld \in BOOLEAN /\ hostHeld \in BOOLEAN /\ hostReplacing \in BOOLEAN
          /\ installer \in {"idle", "installing", "installed"} /\ draft \in {"empty", "present", "cleared"}
          /\ pending \in {"none", "reload", "restart"} /\ windowReplacing \in BOOLEAN /\ retried \in BOOLEAN
Protected == Busy => (nativeHeld /\ hostHeld /\ ~hostReplacing /\ installer # "installing")
DraftSafe == windowReplacing => (~Held /\ draft # "present")
Pinned == /\ (hostHeld => nativeHeld /\ ~hostReplacing)
          /\ (nativeHeld => installer # "installing")
Inv == TypeOK /\ Protected /\ DraftSafe /\ Pinned

Init == /\ phase = "idle" /\ installer = "idle" /\ pending = "none"
        /\ nativeHeld = FALSE /\ hostHeld = FALSE /\ hostReplacing = FALSE
        /\ draft = "empty" /\ windowReplacing = FALSE /\ retried = FALSE

\* code: ui/src/lib/window-updates.ts:13
Begin == /\ phase \in {"idle", "done"} /\ ~windowReplacing
         /\ phase' = "opening" /\ UNCHANGED <<nativeHeld, hostHeld, hostReplacing, installer, draft, pending, windowReplacing, retried>>
\* code: src-tauri/src/speech_updates.rs:21
LockNative == /\ phase = "opening" /\ ~nativeHeld /\ installer # "installing"
              /\ nativeHeld' = TRUE /\ UNCHANGED <<phase, hostHeld, hostReplacing, installer, draft, pending, windowReplacing, retried>>
\* code: host/src/speech-hold.ts:8
LockHost == /\ phase = "opening" /\ nativeHeld /\ ~hostReplacing /\ ~hostHeld
            /\ hostHeld' = TRUE /\ UNCHANGED <<phase, nativeHeld, hostReplacing, installer, draft, pending, windowReplacing, retried>>
\* code: ui/src/features/voice/dictation.ts:113
Record == /\ phase = "opening" /\ nativeHeld /\ hostHeld
          /\ phase' = "recording" /\ UNCHANGED <<nativeHeld, hostHeld, hostReplacing, installer, draft, pending, windowReplacing, retried>>
\* code: ui/src/features/voice/dictation.ts:129
Stop == /\ phase = "recording" /\ phase' = "processing"
        /\ UNCHANGED <<nativeHeld, hostHeld, hostReplacing, installer, draft, pending, windowReplacing, retried>>
\* code: ui/src/features/voice/dictation.ts:166
Preserve == /\ phase \in {"recording", "processing"} /\ phase' = "retry"
            /\ UNCHANGED <<nativeHeld, hostHeld, hostReplacing, installer, draft, pending, windowReplacing, retried>>
\* code: ui/src/features/voice/dictation.ts:136
Retry == /\ phase = "retry" /\ phase' = "processing" /\ retried' = TRUE
         /\ UNCHANGED <<nativeHeld, hostHeld, hostReplacing, installer, draft, pending, windowReplacing>>
\* code: ui/src/features/voice/dictation-window.ts:117
Deliver == /\ phase = "processing" /\ phase' = "closing" /\ draft' = "present"
           /\ UNCHANGED <<nativeHeld, hostHeld, hostReplacing, installer, pending, windowReplacing, retried>>
\* code: ui/src/features/voice/dictation.ts:144
Close == /\ phase \in {"opening", "recording", "processing", "retry"} /\ phase' = "closing"
         /\ UNCHANGED <<nativeHeld, hostHeld, hostReplacing, installer, draft, pending, windowReplacing, retried>>
\* code: src-tauri/src/speech_updates.rs:91
Release == /\ phase = "closing" /\ phase' = "done" /\ hostHeld' = FALSE /\ nativeHeld' = FALSE
           /\ UNCHANGED <<hostReplacing, installer, draft, pending, windowReplacing, retried>>
\* Distinguish an empty initial draft from one the user cleared or sent, only for action coverage.
\* code: ui/src/lib/window-updates.ts:24
ClearDraft == /\ draft = "present" /\ draft' = "cleared"
              /\ UNCHANGED <<phase, nativeHeld, hostHeld, hostReplacing, installer, pending, windowReplacing, retried>>
\* code: ui/src/lib/window-updates.ts:30
Queue == /\ ~windowReplacing /\ pending # "restart" /\ pending' \in {"reload", "restart"}
         /\ UNCHANGED <<phase, nativeHeld, hostHeld, hostReplacing, installer, draft, windowReplacing, retried>>
\* code: ui/src/lib/window-updates.ts:43
ApplyWindow == /\ ~Held /\ draft # "present" /\ pending # "none" /\ ~windowReplacing
               /\ pending' = "none" /\ windowReplacing' = TRUE
               /\ UNCHANGED <<phase, nativeHeld, hostHeld, hostReplacing, installer, draft, retried>>
\* code: host/src/speech-hold.ts:17
ReplaceHost == /\ ~hostHeld /\ ~hostReplacing /\ hostReplacing' = TRUE
               /\ UNCHANGED <<phase, nativeHeld, hostHeld, installer, draft, pending, windowReplacing, retried>>
\* code: src-tauri/src/speech_updates.rs:42
Install == /\ ~nativeHeld /\ installer = "idle" /\ installer' = "installing"
           /\ UNCHANGED <<phase, nativeHeld, hostHeld, hostReplacing, draft, pending, windowReplacing, retried>>
\* code: src-tauri/src/speech_updates.rs:62
FinishInstall == /\ installer = "installing" /\ installer' = "installed"
                 /\ UNCHANGED <<phase, nativeHeld, hostHeld, hostReplacing, draft, pending, windowReplacing, retried>>

Next == Begin \/ LockNative \/ LockHost \/ Record \/ Stop \/ Preserve \/ Retry \/ Deliver \/ Close \/ Release \/ ClearDraft \/ Queue \/ ApplyWindow \/ ReplaceHost \/ Install \/ FinishInstall
Spec == Init /\ [][Next]_vars

THEOREM InitInv == Init => Inv
BY DEF Init, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned

THEOREM StepInv == Inv /\ [Next]_vars => Inv'
<1>1. ASSUME Inv, [Next]_vars PROVE Inv'
  <2>1. CASE Begin
    BY <1>1, <2>1 DEF Begin, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>2. CASE LockNative
    BY <1>1, <2>2 DEF LockNative, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>3. CASE LockHost
    BY <1>1, <2>3 DEF LockHost, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>4. CASE Record
    BY <1>1, <2>4 DEF Record, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>5. CASE Stop
    BY <1>1, <2>5 DEF Stop, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>6. CASE Preserve
    BY <1>1, <2>6 DEF Preserve, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>7. CASE Retry
    BY <1>1, <2>7 DEF Retry, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>8. CASE Deliver
    BY <1>1, <2>8 DEF Deliver, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>9. CASE Close
    BY <1>1, <2>9 DEF Close, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>10. CASE Release
    BY <1>1, <2>10 DEF Release, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>11. CASE ClearDraft
    BY <1>1, <2>11 DEF ClearDraft, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>12. CASE Queue
    BY <1>1, <2>12 DEF Queue, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>13. CASE ApplyWindow
    BY <1>1, <2>13 DEF ApplyWindow, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>14. CASE ReplaceHost
    BY <1>1, <2>14 DEF ReplaceHost, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>15. CASE Install
    BY <1>1, <2>15 DEF Install, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>16. CASE FinishInstall
    BY <1>1, <2>16 DEF FinishInstall, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>17. CASE UNCHANGED vars
    BY <1>1, <2>17 DEF vars, Inv, TypeOK, Protected, Busy, DraftSafe, Held, Pinned
  <2>18. QED BY <1>1, <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11, <2>12, <2>13, <2>14, <2>15, <2>16, <2>17 DEF Next
<1>2. QED BY <1>1

THEOREM Spec => []Inv
BY InitInv, StepInv, PTL DEF Spec
=============================================================================
