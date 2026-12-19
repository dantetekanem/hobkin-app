---- MODULE LocalDictation ----
\* models: ui/src/features/voice/dictation.ts, ui/src/features/voice/dictation-window.ts, ui/src/features/voice/DictationButton.tsx, host/src/voice/dictation.ts
\* words: A single microphone keeps filling its original draft in clip order across navigation. Cancellation invalidates the reply even while Hex is cleaning up.
EXTENDS Naturals, TLAPS
CONSTANTS Chats, None
ASSUME Ids == None \notin Chats

\* pane is the selected composer among the visible chats, or None when covered or elsewhere. Only a start
\* gesture binds owner; retain it to check writes even after returning to idle.
\* Clips are ordered by ordinal, not by audio content: the FIFO is done+1..queued.
\* dest and ticket belong to the client continuation, not the HTTP payload.
VARIABLES phase, pane, owner, mic, queued, done, lastWrite, slot, wav, dest, ticket, event
ui == <<phase, pane, owner, mic>>
clips == <<queued, done, lastWrite>>
job == <<slot, wav, dest, ticket>>
vars == <<ui, clips, job, event>>

\* event distinguishes resets and retries that would only revisit prior states.
TypeOK ==
  /\ phase \in {"idle", "starting", "recording", "transcribing", "retry"}
  /\ pane \in Chats \cup {None} /\ owner \in Chats \cup {None} /\ mic \in BOOLEAN
  /\ queued \in Nat /\ done \in Nat /\ lastWrite \in Chats \cup {None}
  /\ slot \in {"free", "busy", "cleaning"} /\ wav \in BOOLEAN
  /\ dest \in Chats \cup {None} /\ ticket \in Nat
  /\ event \in {"init", "navigate", "focus", "start", "open", "clip", "limit", "stop", "submit", "hex",
                "receive", "fail", "retry", "finish", "discard", "clean"}

CaptureSafe ==
  /\ mic = (phase = "recording")
  /\ phase # "idle" => owner \in Chats
  /\ event = "start" => (phase = "starting" /\ pane = owner)

QueueSafe ==
  /\ done <= queued /\ queued <= done + 5
  /\ phase = "recording" => queued < done + 4
  /\ phase \in {"idle", "starting"} => queued = done
  /\ phase = "retry" => queued > done

BoundResult ==
  /\ lastWrite = None \/ lastWrite = owner
  /\ slot = "busy" => (phase \in {"recording", "transcribing"} /\ dest = owner
                        /\ ticket = done + 1 /\ ticket <= queued)
  /\ slot # "busy" => (dest = None /\ ticket = 0)
  /\ slot = "free" => ~wav

Inv == TypeOK /\ CaptureSafe /\ QueueSafe /\ BoundResult
\* The TLC run bounds the length of each recording; the proof has no duration bound.
SmallRun == queued <= 7

Init ==
  /\ phase = "idle" /\ pane = None /\ owner = None /\ mic = FALSE
  /\ queued = 0 /\ done = 0 /\ lastWrite = None
  /\ slot = "free" /\ wav = FALSE /\ dest = None /\ ticket = 0 /\ event = "init"

\* code: ui/src/app/view-store.ts:345
\* words: Changing screens during startup or capture can hide the original controls, not end the session.
Navigate ==
  /\ pane' \in Chats \cup {None} /\ pane' # pane
  /\ UNCHANGED <<phase, owner, mic, clips, job>> /\ event' = "navigate"

\* code: ui/src/app/grid-store.ts:125
\* words: Selecting a different visible pane changes the next shortcut target, never an existing recording.
FocusPane ==
  /\ pane \in Chats /\ pane' \in Chats /\ pane' # pane
  /\ UNCHANGED <<phase, owner, mic, clips, job>> /\ event' = "focus"

\* code: ui/src/features/voice/dictation-window.ts:163
\* words: A trusted shortcut or click on a visible writable local draft pins the receiver.
Start ==
  /\ phase = "idle" /\ pane \in Chats /\ owner' = pane /\ phase' = "starting"
  /\ queued' = 0 /\ done' = 0 /\ lastWrite' = None
  /\ UNCHANGED <<pane, mic, job>> /\ event' = "start"

\* code: ui/src/features/voice/dictation.ts:109
\* words: A successful availability check and uncancelled microphone grant enable capture.
Open ==
  /\ phase = "starting" /\ phase' = "recording" /\ mic' = TRUE
  /\ UNCHANGED <<pane, owner, clips, job>> /\ event' = "open"

\* code: ui/src/features/voice/dictation.ts:88
Clip ==
  /\ mic /\ queued < done + 3 /\ queued' = queued + 1
  /\ UNCHANGED <<ui, done, lastWrite, job>> /\ event' = "clip"

\* code: ui/src/features/voice/dictation.ts:89
\* words: The fourth pending clip stops the mic. A split can leave one additional nonempty tail.
Limit ==
  /\ mic /\ queued = done + 3 /\ queued' \in {queued + 1, queued + 2}
  /\ phase' = "transcribing" /\ mic' = FALSE
  /\ UNCHANGED <<pane, owner, done, lastWrite, job>> /\ event' = "limit"

\* code: ui/src/features/voice/dictation.ts:126
\* words: Stop from any screen, full editor, Voice Mode or mic loss closes capture before draining.
Stop ==
  /\ mic /\ phase' = "transcribing" /\ mic' = FALSE
  /\ queued' \in {queued, queued + 1}
  /\ UNCHANGED <<pane, owner, done, lastWrite, job>> /\ event' = "stop"

\* code: host/src/voice/dictation.ts:163
\* words: Only one authenticated request owns the host slot; drain always selects the oldest pending clip.
Submit ==
  /\ phase \in {"recording", "transcribing"} /\ done < queued /\ slot = "free"
  /\ slot' = "busy" /\ dest' = owner /\ ticket' = done + 1
  /\ UNCHANGED <<ui, clips, wav>> /\ event' = "submit"

\* code: host/src/voice/dictation.ts:78
Hex ==
  /\ slot = "busy" /\ ~wav /\ wav' = TRUE
  /\ UNCHANGED <<ui, clips, slot, dest, ticket>> /\ event' = "hex"

Release == slot' = "free" /\ wav' = FALSE /\ dest' = None /\ ticket' = 0

\* code: ui/src/features/voice/dictation.ts:152
\* words: A successful clip advances once after cleanup. Silence advances without writing anything.
Receive ==
  /\ slot = "busy" /\ done' = ticket /\ Release
  /\ lastWrite' \in (IF wav THEN {lastWrite, dest} ELSE {lastWrite})
  /\ UNCHANGED <<ui, queued>> /\ event' = "receive"

\* Relinquish the client continuation immediately. The host may still be reaping its child.
Abort == slot' = (IF slot = "busy" THEN "cleaning" ELSE slot)
         /\ dest' = None /\ ticket' = 0 /\ UNCHANGED wav

\* code: ui/src/features/voice/dictation.ts:162
\* words: A failed request, including timeout or a busy host, keeps the failed head and any tail.
Fail ==
  /\ phase \in {"recording", "transcribing"} /\ done < queued
  /\ phase' = "retry" /\ mic' = FALSE /\ queued' \in (IF mic THEN {queued, queued + 1} ELSE {queued})
  /\ Abort /\ UNCHANGED <<pane, owner, done, lastWrite>> /\ event' = "fail"

\* code: ui/src/features/voice/dictation.ts:132
Retry ==
  /\ phase = "retry" /\ phase' = "transcribing"
  /\ UNCHANGED <<mic, pane, owner, clips, job>> /\ event' = "retry"

\* code: ui/src/features/voice/dictation.ts:157
Finish ==
  /\ phase = "transcribing" /\ queued = done /\ phase' = "idle"
  /\ UNCHANGED <<mic, pane, owner, clips, job>> /\ event' = "finish"

\* code: ui/src/features/voice/dictation.ts:137
\* words: Cancellation (including a hidden window during startup), discard, host loss or unload invalidates pending results.
Discard ==
  /\ phase # "idle" /\ phase' = "idle" /\ mic' = FALSE /\ queued' = done /\ Abort
  /\ UNCHANGED <<pane, owner, done, lastWrite>> /\ event' = "discard"

\* code: host/src/voice/dictation.ts:162
\* words: An aborted request releases the slot only after cleanup, even if a new recording has started.
Clean ==
  /\ slot = "cleaning" /\ Release /\ UNCHANGED <<ui, clips>> /\ event' = "clean"

Next == Navigate \/ FocusPane \/ Start \/ Open \/ Clip \/ Limit \/ Stop \/ Submit \/ Hex \/ Receive
        \/ Fail \/ Retry \/ Finish \/ Discard \/ Clean
Spec == Init /\ [][Next]_vars

KeepsSession == pane' # pane => UNCHANGED <<phase, owner, mic, clips, job>>
NavigationSafe == [][KeepsSession]_vars
InOrder == [][done' > done => (done' = done + 1 /\ slot = "busy" /\ dest = owner)]_vars
NoLateWrite == [][slot # "busy" /\ phase # "idle" => lastWrite' = lastWrite]_vars
RetryWithoutCapture == [][phase = "retry" => (~mic' /\ done' = done)]_vars
CleanupBeforeReuse == [][slot = "cleaning" => (slot' # "busy" /\ lastWrite' \in {None, lastWrite})]_vars

LEMMA Initial == Init => Inv
  BY Ids, SMT DEF Init, Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult

LEMMA Inductive == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Start
  BY <1>1, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Start, ui, clips, job
<1>2. CASE Open
  BY <1>2, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Open, ui, clips, job
<1>3. CASE Clip
  BY <1>3, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Clip, ui, clips, job
<1>4. CASE Limit
  BY <1>4, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Limit, ui, clips, job
<1>5. CASE Stop
  BY <1>5, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Stop, ui, clips, job
<1>6. CASE Submit
  BY <1>6, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Submit, ui, clips, job
<1>7. CASE Hex
  BY <1>7, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Hex, ui, clips, job
<1>8. CASE Receive
  BY <1>8, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Receive, Release, ui, clips, job
<1>9. CASE Fail
  BY <1>9, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Fail, Abort, ui, clips, job
<1>10. CASE Retry
  BY <1>10, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Retry, ui, clips, job
<1>11. CASE Finish
  BY <1>11, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Finish, ui, clips, job
<1>12. CASE Discard
  BY <1>12, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Discard, Abort, ui, clips, job
<1>13. CASE Clean
  BY <1>13, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Clean, Release, ui, clips, job
<1>14. CASE UNCHANGED vars
  BY <1>14, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, vars, ui, clips, job
<1>15. CASE Navigate
  BY <1>15, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, Navigate, ui, clips, job
<1>16. CASE FocusPane
  BY <1>16, Ids, SMT DEF Inv, TypeOK, CaptureSafe, QueueSafe, BoundResult, FocusPane, ui, clips, job
<1>17. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16 DEF Next

THEOREM Safety == Spec => []Inv
  BY Initial, Inductive, PTL DEF Spec

THEOREM NavigationKeepsSession == Spec => NavigationSafe
<1>1. [Next]_vars => [KeepsSession]_vars
  BY SMT DEF Next, Navigate, FocusPane, Start, Open, Clip, Limit, Stop, Submit, Hex, Receive, Fail,
             Retry, Finish, Discard, Clean, KeepsSession, vars, ui, clips, job
<1>2. QED
  BY <1>1, PTL DEF Spec, NavigationSafe
====
