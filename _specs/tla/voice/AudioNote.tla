---- MODULE AudioNote ----
\* models: ui/src/features/voice/audio-note.ts, ui/src/features/voice/audio-note-state.ts, ui/src/features/voice/audio-message.ts, ui/src/features/voice/audio.ts, host/src/audio-notes.ts, ui/src/features/chat/chat-store.ts
\* words: Recording begins on the first PCM frame, even silence. An explicit send saves a local file; chat gets a reference and signal measurements, never the samples.
EXTENDS Naturals, TLAPS

\* Project one composer and one send continuation. A change of home can drop
\* local ownership before an old continuation settles; other concurrent sends
\* are outside this projection. The stored set records only completed local recordings.
\* A recording id represents a nonempty PCM clip once published; 0 means absent.
\* serial also stands for capture identity, so a stale permission reply never
\* becomes authority for a new recording. Track one arbitrary abandoned reply;
\* untracked abandoned replies have the same no-effect behavior.
\* The PCM and signal measurements are abstracted by their originating clip id;
\* no audio bytes, transcript contents, codec, or device internals are modeled.
\* event is a history label, distinguishing otherwise identical outcomes and
\* playback gestures. No transition reads it as a guard.
VARIABLES cap, serial, stale, sampled, draft,
          job, note, owned, stored, delivered, event
capture == <<cap, serial, stale, sampled, draft>>
request == <<job, note, owned, stored, delivered>>
vars == <<capture, request, event>>

Init ==
  /\ cap = "idle" /\ serial = 0 /\ stale = 0 /\ sampled = FALSE /\ draft = 0
  /\ job = "idle" /\ note = 0 /\ owned = FALSE /\ stored = {} /\ delivered = 0 /\ event = "init"

\* code: ui/src/features/voice/audio-note.ts:102
\* words: The main window shortcut or Option-click starts a local permission request, not a network send.
Start ==
  /\ cap = "idle" /\ draft = 0 /\ ~owned /\ cap' = "permission" /\ serial' = serial + 1
  /\ UNCHANGED <<stale, sampled, draft, request>> /\ event' = "start"

\* code: ui/src/features/voice/audio.ts:768
\* words: Only the current session can keep the granted microphone.
Grant ==
  /\ cap = "permission" /\ cap' = "opening"
  /\ UNCHANGED <<serial, stale, sampled, draft, request>> /\ event' = "grant"

\* code: ui/src/features/voice/audio-note.ts:108
Deny ==
  /\ cap \in {"permission", "opening"} /\ cap' = "idle"
  /\ UNCHANGED <<serial, stale, sampled, draft, request>> /\ event' = "deny"

\* code: ui/src/features/voice/audio-note.ts:117
\* words: Cancel, hide or unmount disposes of the active capture, never publishing its samples.
Cancel ==
  /\ cap # "idle" /\ cap' = "idle" /\ sampled' = FALSE
  /\ stale' \in (IF cap = "permission" THEN {stale, serial} ELSE {stale})
  /\ UNCHANGED <<serial, draft, request>> /\ event' = "cancel"

\* code: ui/src/features/voice/audio.ts:764
\* words: The late granted stream is disposed instead of being adopted, even if another capture is active.
LateGrant ==
  /\ stale # 0 /\ stale' = 0
  /\ UNCHANGED <<cap, serial, sampled, draft, request>> /\ event' = "late"

\* code: ui/src/features/voice/audio-note.ts:77
\* words: The first frame, even silence, is retained and establishes readiness without waiting for speech or start() completion.
Sample ==
  /\ cap = "opening" /\ cap' = "recording" /\ sampled' = TRUE
  /\ UNCHANGED <<serial, stale, draft, request>> /\ event' = "sample"

LocalStop == /\ cap = "recording" /\ cap' = "idle" /\ sampled' = FALSE
             /\ UNCHANGED <<serial, stale, request>>

\* code: ui/src/features/voice/audio-note.ts:113
Stop == LocalStop /\ draft' = serial /\ event' = "stop"

\* code: ui/src/features/voice/audio-note.ts:79
\* words: The duration bound stops capture and leaves a local preview, just like stopping with samples.
Limit == LocalStop /\ draft' = serial /\ event' = "limit"

\* code: ui/src/features/voice/audio-note.ts:121
Remove ==
  /\ draft # 0 /\ draft' = 0
  /\ UNCHANGED <<cap, serial, stale, sampled, request>> /\ event' = "remove"

\* code: ui/src/features/voice/AudioNoteDraft.tsx:16
PreviewPlayback ==
  /\ draft # 0 /\ UNCHANGED <<capture, request>> /\ event' = "play-preview"

\* code: ui/src/features/voice/audio-note.ts:127
\* words: A changed home clears previews and retry ownership, even if an old request has yet to finish.
ChangeHome ==
  /\ cap' = "idle" /\ sampled' = FALSE /\ draft' = 0 /\ owned' = FALSE /\ delivered' = 0
  /\ stale' \in (IF cap = "permission" THEN {stale, serial} ELSE {stale})
  /\ UNCHANGED <<serial, job, note, stored>> /\ event' = "home"

\* code: ui/src/features/chat/chat-store.ts:165
\* words: Explicit send takes the preview and owns the exact clip for this continuation.
Send ==
  /\ job = "idle" /\ draft # 0 /\ note' = draft /\ draft' = 0 /\ owned' = TRUE /\ job' = "rpc"
  /\ UNCHANGED <<cap, serial, stale, sampled, stored, delivered>> /\ event' = "send"

\* code: host/src/audio-notes.ts:48
\* words: Only a bounded, well-formed clip can be written on this Mac.
Validate ==
  /\ job = "rpc" /\ job' = "local"
  /\ UNCHANGED <<capture, note, owned, stored, delivered>> /\ event' = "validate"

\* code: host/src/audio-notes.ts:59
\* words: One private WAV is saved in full before returning the local reference and signal measurements.
SaveLocal ==
  /\ job = "local" /\ job' = "saved" /\ stored' = stored \cup {note}
  /\ UNCHANGED <<capture, note, owned, delivered>> /\ event' = "save"

\* code: ui/src/features/chat/chat-store.ts:214
\* words: The chat handoff uses a reference to the saved file and the measurements, not the original PCM.
BeginHandoff ==
  /\ job = "saved" /\ owned /\ job' = "chat"
  /\ UNCHANGED <<capture, note, owned, stored, delivered>> /\ event' = "chat"

\* code: ui/src/features/chat/chat-store.ts:219
\* words: A confirmed completion of the current home can expose the stored recording in chat.
ChatAccept ==
  /\ job = "chat" /\ job' = "idle" /\ note' = 0 /\ owned' = FALSE
  /\ delivered' = (IF owned THEN note ELSE delivered)
  /\ UNCHANGED <<capture, stored>> /\ event' = "handoff"

\* code: ui/src/features/hobkins/HobkinScreen.tsx:1069
\* words: A queued durable request that may have run is not safe to restore or send again automatically; the agent chat waits for confirmation.
ChatIndeterminate ==
  /\ job = "chat" /\ job' = "idle" /\ note' = 0 /\ owned' = FALSE
  /\ UNCHANGED <<capture, stored, delivered>> /\ event' = "indeterminate"

Refusable == {"reject-rpc", "reject-store", "reject-chat"}
ReleaseAndRestore ==
  /\ job' = "idle" /\ note' = 0 /\ owned' = FALSE
  /\ draft' = (IF owned THEN note ELSE draft)
  /\ UNCHANGED <<cap, serial, stale, sampled, stored, delivered>>

\* code: host/src/audio-notes.ts:46
\* words: A validation failure restores only a still-owned draft.
RejectRpc == job = "rpc" /\ ReleaseAndRestore /\ event' = "reject-rpc"

\* code: host/src/audio-notes.ts:61
\* words: Persistence failure exposes no partial result reference to chat.
RejectStore == job = "local" /\ ReleaseAndRestore /\ event' = "reject-store"

\* code: ui/src/features/chat/chat-store.ts:234
\* words: Chat refusal does not undo a successful local save and cannot resurrect a superseded draft.
RejectChat == job \in {"saved", "chat"} /\ ReleaseAndRestore /\ event' = "reject-chat"

\* code: ui/src/features/voice/AudioNotePlayback.tsx:24
\* words: The saved recording plays through ordinary local audio controls, only on a user playback request.
ClipPlayback ==
  /\ delivered # 0 /\ UNCHANGED <<capture, request>> /\ event' = "play-clip"

Next == Start \/ Grant \/ Deny \/ Cancel \/ LateGrant \/ Sample \/ Stop \/ Limit \/ Remove \/ PreviewPlayback
        \/ ChangeHome \/ Send \/ Validate \/ SaveLocal
        \/ BeginHandoff \/ ChatAccept \/ ChatIndeterminate
        \/ RejectRpc \/ RejectStore \/ RejectChat \/ ClipPlayback
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ cap \in {"idle", "permission", "opening", "recording"} /\ sampled \in BOOLEAN
  /\ serial \in Nat /\ stale \in Nat /\ draft \in Nat /\ note \in Nat /\ delivered \in Nat
  /\ job \in {"idle", "rpc", "local", "saved", "chat"} /\ owned \in BOOLEAN
  /\ stored \subseteq Nat \ {0}
  /\ event \in {"init", "start", "grant", "deny", "cancel", "late", "sample", "stop", "limit", "remove",
                "play-preview", "home", "send", "validate", "save", "chat", "handoff",
                "indeterminate", "play-clip"}
                \cup Refusable

CaptureSafe ==
  /\ draft \in {0, serial} /\ stale <= serial
  /\ sampled = (cap = "recording")
  /\ cap # "idle" => (stale < serial /\ draft = 0)
  /\ owned => (job # "idle" /\ cap = "idle" /\ draft = 0 /\ note = serial)

HandoffSafe ==
  /\ note <= serial /\ (job = "idle") = (note = 0)
  /\ job \in {"saved", "chat"} => note \in stored
  /\ delivered = 0 \/ delivered \in stored

Inv == TypeOK /\ CaptureSafe /\ HandoffSafe
\* Bound how many local captures are started in TLC, not in the inductive proof.
SmallRun == serial <= 3

Safeguards ==
  /\ event' = "late" => UNCHANGED <<cap, serial, sampled, draft, request>>
  /\ job = "idle" /\ job' # "idle" => (event' = "send" /\ draft # 0 /\ note' = draft /\ draft' = 0)
  /\ event' = "sample" => (cap = "opening" /\ cap' = "recording" /\ sampled')
  /\ event' \in {"stop", "limit"} => (sampled /\ draft' = serial)
  /\ job # "local" /\ job' = "local" => (job = "rpc" /\ note' = note)
  /\ stored' # stored => (job = "local" /\ job' = "saved" /\ stored' = stored \cup {note})
  /\ job # "chat" /\ job' = "chat" => (job = "saved" /\ owned /\ note \in stored)
  /\ delivered' # delivered /\ delivered' # 0 => (job = "chat" /\ owned /\ delivered' = note /\ note \in stored)
  /\ event' = "indeterminate" => (~owned' /\ UNCHANGED <<draft, delivered>>)
  /\ event' = "home" => (cap' = "idle" /\ draft' = 0 /\ ~owned')
  /\ event' \in Refusable =>
       /\ job' = "idle" /\ UNCHANGED <<cap, serial, stale, sampled, stored, delivered>>
       /\ (owned => draft' = note)
       /\ (~owned => draft' = draft)
  /\ event' = "play-preview" => draft # 0
  /\ event' = "play-clip" => delivered \in stored

TransitionSafety == [][Safeguards]_vars

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, CaptureSafe, HandoffSafe, Refusable

LEMMA Inductive == Inv /\ [Next]_vars => Inv' /\ [Safeguards]_vars
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ [Safeguards]_vars
  OBVIOUS
<1> USE DEF Inv, TypeOK, CaptureSafe, HandoffSafe, Refusable, Safeguards, vars, capture, request
<1>1. CASE Start
  BY <1>1, SMT DEF Start
<1>2. CASE Grant
  BY <1>2, SMT DEF Grant
<1>3. CASE Deny
  BY <1>3, SMT DEF Deny
<1>4. CASE Cancel
  BY <1>4, SMT DEF Cancel
<1>5. CASE LateGrant
  BY <1>5, SMT DEF LateGrant
<1>6. CASE Sample
  BY <1>6, SMT DEF Sample
<1>7. CASE Stop
  BY <1>7, SMT DEF Stop, LocalStop
<1>8. CASE Limit
  BY <1>8, SMT DEF Limit, LocalStop
<1>9. CASE Remove
  BY <1>9, SMT DEF Remove
<1>10. CASE PreviewPlayback
  BY <1>10, SMT DEF PreviewPlayback
<1>11. CASE ChangeHome
  BY <1>11, SMT DEF ChangeHome
<1>12. CASE Send
  BY <1>12, SMT DEF Send
<1>13. CASE Validate
  BY <1>13, SMT DEF Validate
<1>14. CASE SaveLocal
  BY <1>14, SMT DEF SaveLocal
<1>15. CASE BeginHandoff
  BY <1>15, SMT DEF BeginHandoff
<1>16. CASE ChatAccept
  BY <1>16, SMT DEF ChatAccept
<1>17. CASE ChatIndeterminate
  BY <1>17, SMT DEF ChatIndeterminate
<1>18. CASE RejectRpc
  BY <1>18, SMT DEF RejectRpc, ReleaseAndRestore
<1>19. CASE RejectStore
  BY <1>19, SMT DEF RejectStore, ReleaseAndRestore
<1>20. CASE RejectChat
  BY <1>20, SMT DEF RejectChat, ReleaseAndRestore
<1>21. CASE ClipPlayback
  BY <1>21, SMT DEF ClipPlayback
<1>22. CASE UNCHANGED vars
  BY <1>22, SMT
<1>23. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12,
     <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19, <1>20, <1>21, <1>22 DEF Next

THEOREM Safety == Spec => []Inv /\ TransitionSafety
<1>1. Spec => []Inv
  BY Initial, Inductive, PTL DEF Spec
<1>2. QED
  BY <1>1, Inductive, PTL DEF Spec, TransitionSafety
====
