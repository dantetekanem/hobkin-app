---- MODULE DictationScreenCapture ----
\* models: ui/src/features/voice/dictation-window.ts, ui/src/features/voice/screen-capture.ts, src-tauri/src/screen_capture.rs
\* words: Screen-captured dictation pairs Shift+Ctrl+Cmd+V and the composer toggle with local Hex dictation, freezing capture on mic stop, pinning finalized captures to the originating draft, and protecting active and drafted captures from TTL auto-cleanup.
EXTENDS TLAPS
CONSTANTS Chats, None
ASSUME Ids == None \notin Chats

VARIABLES phase, owner, armed, cap, draftCap, sentExists, lastOwner, lastAttach, event
session == <<phase, owner, armed, cap>>
storage == <<draftCap, sentExists, lastOwner, lastAttach>>
vars == <<session, storage, event>>

TypeOK ==
  /\ phase \in {"idle", "recording", "transcribing", "retry"}
  /\ owner \in Chats \cup {None}
  /\ armed \in [Chats -> BOOLEAN]
  /\ cap \in {"none", "capturing", "paused"}
  /\ draftCap \in [Chats -> BOOLEAN]
  /\ sentExists \in BOOLEAN
  /\ lastOwner \in Chats \cup {None}
  /\ lastAttach \in Chats \cup {None}
  /\ event \in {
       "init", "arm", "startPlain", "startScreen", "pauseScreen", "resumeScreen",
       "stop", "fail", "retry", "finalize", "finishNoCap", "discard",
       "dropDraft", "sendDraft", "sweep"
     }

SessionSafe ==
  /\ (phase = "idle") <=> (owner = None)
  /\ phase = "idle" => cap = "none"
  /\ cap = "capturing" => phase = "recording"

AttachPinned ==
  /\ phase # "idle" => lastOwner = owner
  /\ lastAttach = None \/ lastAttach = lastOwner

Inv == TypeOK /\ SessionSafe /\ AttachPinned

Init ==
  /\ phase = "idle"
  /\ owner = None
  /\ armed = [c \in Chats |-> FALSE]
  /\ cap = "none"
  /\ draftCap = [c \in Chats |-> FALSE]
  /\ sentExists = FALSE
  /\ lastOwner = None
  /\ lastAttach = None
  /\ event = "init"

\* code: ui/src/features/voice/dictation-window.ts:106
\* words: While idle, the composer screen-capture toggle arms or disarms the next Ctrl+Cmd+V session for that chat.
ArmToggle(c) ==
  /\ phase = "idle"
  /\ armed' = [armed EXCEPT ![c] = ~armed[c]]
  /\ UNCHANGED <<phase, owner, cap, storage>>
  /\ event' = "arm"

\* code: ui/src/features/voice/dictation-window.ts:194
\* words: Ctrl+Cmd+V starts dictation for one chat, consuming any armed toggle so future sessions default back to off.
StartPlain(c) ==
  /\ phase = "idle"
  /\ phase' = "recording"
  /\ owner' = c
  /\ armed' = [armed EXCEPT ![c] = FALSE]
  /\ cap' = IF armed[c] THEN "capturing" ELSE "none"
  /\ lastOwner' = c
  /\ lastAttach' = None
  /\ UNCHANGED <<draftCap, sentExists>>
  /\ event' = "startPlain"

\* code: ui/src/features/voice/dictation-window.ts:310
\* words: Shift+Ctrl+Cmd+V starts dictation with screen capture active immediately and clears any pre-armed flag.
StartScreen(c) ==
  /\ phase = "idle"
  /\ phase' = "recording"
  /\ owner' = c
  /\ armed' = [armed EXCEPT ![c] = FALSE]
  /\ cap' = "capturing"
  /\ lastOwner' = c
  /\ lastAttach' = None
  /\ UNCHANGED <<draftCap, sentExists>>
  /\ event' = "startScreen"

\* code: src-tauri/src/screen_capture.rs:934
\* words: Pressing Shift+Ctrl+Cmd+V or clicking the toggle while capturing pauses frame capture without stopping dictation.
PauseScreen ==
  /\ phase = "recording"
  /\ cap = "capturing"
  /\ cap' = "paused"
  /\ UNCHANGED <<phase, owner, armed, storage>>
  /\ event' = "pauseScreen"

\* code: src-tauri/src/screen_capture.rs:944
\* words: Pressing Shift+Ctrl+Cmd+V or clicking the toggle while recording starts or resumes frame capture mid-session.
ResumeScreen ==
  /\ phase = "recording"
  /\ cap \in {"none", "paused"}
  /\ cap' = "capturing"
  /\ UNCHANGED <<phase, owner, armed, storage>>
  /\ event' = "resumeScreen"

\* code: ui/src/features/voice/dictation-window.ts:333
\* words: Stopping dictation closes the mic and immediately pauses active screen capture before Hex finishes draining.
Stop ==
  /\ phase = "recording"
  /\ phase' = "transcribing"
  /\ cap' = IF cap = "capturing" THEN "paused" ELSE cap
  /\ UNCHANGED <<owner, armed, storage>>
  /\ event' = "stop"

\* code: ui/src/features/voice/dictation.ts:190
\* words: A transcription failure freezes any active screen capture and enters retry without losing the captured frames.
Fail ==
  /\ phase \in {"recording", "transcribing"}
  /\ phase' = "retry"
  /\ cap' = IF cap = "capturing" THEN "paused" ELSE cap
  /\ UNCHANGED <<owner, armed, storage>>
  /\ event' = "fail"

\* code: ui/src/features/voice/dictation.ts:160
\* words: Retrying failed clips resumes draining without reopening screen capture.
Retry ==
  /\ phase = "retry"
  /\ phase' = "transcribing"
  /\ UNCHANGED <<owner, armed, cap, storage>>
  /\ event' = "retry"

\* code: src-tauri/src/screen_capture.rs:973
\* words: Completing transcription with a capture writes metadata.txt and attaches the draft chip only to the session owner.
Finalize ==
  /\ phase = "transcribing"
  /\ cap = "paused"
  /\ phase' = "idle"
  /\ owner' = None
  /\ cap' = "none"
  /\ draftCap' = [draftCap EXCEPT ![owner] = TRUE]
  /\ lastAttach' = owner
  /\ UNCHANGED <<armed, sentExists, lastOwner>>
  /\ event' = "finalize"

\* code: ui/src/features/voice/dictation-window.ts:347
\* words: Completing an audio-only session returns to idle without touching any draft captures.
FinishNoCap ==
  /\ phase = "transcribing"
  /\ cap = "none"
  /\ phase' = "idle"
  /\ owner' = None
  /\ UNCHANGED <<armed, cap, storage>>
  /\ event' = "finishNoCap"

\* code: ui/src/features/voice/dictation-window.ts:377
\* words: Discarding or cancelling a session stops and deletes its active temp capture immediately.
Discard ==
  /\ phase # "idle"
  /\ phase' = "idle"
  /\ owner' = None
  /\ cap' = "none"
  /\ UNCHANGED <<armed, storage>>
  /\ event' = "discard"

\* code: ui/src/features/voice/screen-capture.ts:133
\* words: Dropping a draft chip removes it from the composer and deletes its temp folder immediately.
DropDraft(c) ==
  /\ draftCap[c]
  /\ draftCap' = [draftCap EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<session, sentExists, lastOwner, lastAttach>>
  /\ event' = "dropDraft"

\* code: ui/src/features/voice/screen-capture.ts:155
\* words: Sending a message releases its draft lock so the temp folder stays readable for agents until TTL cleanup.
SendDraft(c) ==
  /\ draftCap[c]
  /\ draftCap' = [draftCap EXCEPT ![c] = FALSE]
  /\ sentExists' = TRUE
  /\ UNCHANGED <<session, lastOwner, lastAttach>>
  /\ event' = "sendDraft"

\* code: src-tauri/src/screen_capture.rs:593
\* words: Periodic and startup TTL sweeps remove only expired released captures, never active or drafted ones.
Sweep ==
  /\ sentExists
  /\ sentExists' = FALSE
  /\ UNCHANGED <<session, draftCap, lastOwner, lastAttach>>
  /\ event' = "sweep"

Next ==
  \/ \E c \in Chats : ArmToggle(c)
  \/ \E c \in Chats : StartPlain(c)
  \/ \E c \in Chats : StartScreen(c)
  \/ PauseScreen
  \/ ResumeScreen
  \/ Stop
  \/ Fail
  \/ Retry
  \/ Finalize
  \/ FinishNoCap
  \/ Discard
  \/ \E c \in Chats : DropDraft(c)
  \/ \E c \in Chats : SendDraft(c)
  \/ Sweep

Spec == Init /\ [][Next]_vars

CaptureStopsWhenMicCloses == [][phase' \in {"transcribing", "retry", "idle"} => cap' # "capturing"]_vars
DiscardClearsCapture == [][event' = "discard" => (phase' = "idle" /\ cap' = "none")]_vars
SweeperProtectsActiveAndDraft == [][event' = "sweep" => (cap' = cap /\ draftCap' = draftCap /\ sentExists /\ ~sentExists')]_vars
StartConsumesArmed == [][event' \in {"startPlain", "startScreen"} => (owner' \in Chats /\ ~armed'[owner'])]_vars

LEMMA Initial == Init => Inv
  BY Ids, SMT DEF Init, Inv, TypeOK, SessionSafe, AttachPinned

LEMMA Inductive == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE \E c \in Chats : ArmToggle(c)
  BY <1>1, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, ArmToggle, session, storage
<1>2. CASE \E c \in Chats : StartPlain(c)
  BY <1>2, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, StartPlain, session, storage
<1>3. CASE \E c \in Chats : StartScreen(c)
  BY <1>3, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, StartScreen, session, storage
<1>4. CASE PauseScreen
  BY <1>4, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, PauseScreen, session, storage
<1>5. CASE ResumeScreen
  BY <1>5, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, ResumeScreen, session, storage
<1>6. CASE Stop
  BY <1>6, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, Stop, session, storage
<1>7. CASE Fail
  BY <1>7, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, Fail, session, storage
<1>8. CASE Retry
  BY <1>8, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, Retry, session, storage
<1>9. CASE Finalize
  BY <1>9, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, Finalize, session, storage
<1>10. CASE FinishNoCap
  BY <1>10, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, FinishNoCap, session, storage
<1>11. CASE Discard
  BY <1>11, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, Discard, session, storage
<1>12. CASE \E c \in Chats : DropDraft(c)
  BY <1>12, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, DropDraft, session, storage
<1>13. CASE \E c \in Chats : SendDraft(c)
  BY <1>13, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, SendDraft, session, storage
<1>14. CASE Sweep
  BY <1>14, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, Sweep, session, storage
<1>15. CASE UNCHANGED vars
  BY <1>15, Ids, SMT DEF Inv, TypeOK, SessionSafe, AttachPinned, vars, session, storage
<1>16. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15 DEF Next

THEOREM Safety == Spec => []Inv
  BY Initial, Inductive, PTL DEF Spec

THEOREM SweeperSafety == Spec => SweeperProtectsActiveAndDraft
<1>1. [Next]_vars => [event' = "sweep" => (cap' = cap /\ draftCap' = draftCap /\ sentExists /\ ~sentExists')]_vars
  BY Ids, SMT DEF Next, ArmToggle, StartPlain, StartScreen, PauseScreen, ResumeScreen, Stop, Fail, Retry, Finalize, FinishNoCap, Discard, DropDraft, SendDraft, Sweep, vars, session, storage
<1>2. QED
  BY <1>1, PTL DEF Spec, SweeperProtectsActiveAndDraft
====
