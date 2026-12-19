---- MODULE AudioNote ----
\* models: ui/src/features/voice/audio-note.ts, ui/src/features/voice/audio-note-state.ts, ui/src/features/voice/audio-message.ts, ui/src/features/voice/audio-upload.ts, ui/src/features/chat/chat-store.ts, ui/src/features/hobkins/HobkinScreen.tsx, ui/src/features/chat/gloss-playback.ts, ui/src/features/voice/AudioNotePlayback.tsx
\* words: Keep recordings in capture order. Take and safely restore them together, and offer one chat message only after all clips have local references.
EXTENDS Naturals, TLAPS

\* One composer, its audio-bearing sends, and one player. A batch is a set of
\* clip identities interpreted in increasing capture serial order: the model
\* cannot represent reordering, repeated identities, or multiple renditions of
\* one clip. Data, codec, and the filesystem are outside this projection.
\* chunks counts nonempty PCM chunks, not time. There is no capture bound in
\* Next. Error/idle/ready share the inactive capture phase; any prior clips
\* remain in draft while capture hides the list. Only one composer is modeled.
\* cache projects successful results within one home/connection epoch. Link
\* changes within a home, write protocol and cache lifetime are not modeled.
\* On home change, forget local ownership; callbacks from the previous home
\* cannot mutate the current composer's draft, cache, or playback.
\* retired tracks accepted or possibly accepted owned clips (not safe to retry).
\* The indeterminate action is the durable-agent queue case; transport outcomes
\* and server-side exactly-once delivery are outside the projection.
\* event labels transitions for coverage and safety checks, never for guards.
VARIABLES cap, serial, stale, chunks, draft,
          job, batch, cache, delivered, retired, staleSend, playback, selected, event
capture == <<cap, serial, stale, chunks, draft>>
request == <<job, batch, cache, delivered, retired, staleSend>>
player == <<playback, selected>>
vars == <<capture, request, player, event>>
Preview == {"draftLoad", "draftPlay"}
ChatPlayback == {"clipLoad", "clipPlay"}
IdlePlayer == <<"still", 0>>
DropPreview == IF playback \in Preview THEN IdlePlayer ELSE player

Init ==
  /\ cap = "idle" /\ serial = 0 /\ stale = 0 /\ chunks = 0 /\ draft = {}
  /\ job = "idle" /\ batch = {} /\ cache = {} /\ delivered = {} /\ retired = {} /\ staleSend = FALSE
  /\ playback = "still" /\ selected = 0 /\ event = "init"

\* code: ui/src/features/voice/audio-note.ts:267
\* words: Start from idle, ready, or error, stopping any preview of this draft but retaining every clip.
Start ==
  /\ cap = "idle" /\ job = "idle" /\ cap' = "permission" /\ serial' = serial + 1
  /\ playback' = IF playback \in Preview THEN "still" ELSE playback
  /\ selected' = IF playback \in Preview THEN 0 ELSE selected
  /\ UNCHANGED <<stale, chunks, draft, request>> /\ event' = "start"

\* code: ui/src/features/voice/audio.ts:839
Grant ==
  /\ cap = "permission" /\ cap' = "opening"
  /\ UNCHANGED <<serial, stale, chunks, draft, request, player>> /\ event' = "grant"

DiscardCapture ==
  /\ cap # "idle" /\ cap' = "idle" /\ chunks' = 0
  /\ stale' \in (IF cap \in {"permission", "opening"} THEN {stale, serial} ELSE {stale})
  /\ UNCHANGED <<serial, draft, request, player>>

\* code: ui/src/features/voice/audio-note.ts:284
\* words: An error discards only the active capture, not earlier draft clips.
Fail == DiscardCapture /\ event' = "fail"

\* code: ui/src/features/voice/audio-note.ts:327
\* words: Cancel, hide, interrupt or unmount discards only the active capture.
Cancel == DiscardCapture /\ event' = "cancel"

\* code: ui/src/features/voice/audio.ts:835
\* words: A late grant is disposed rather than adopted by a newer capture.
LateGrant ==
  /\ stale # 0 /\ stale' = 0
  /\ UNCHANGED <<cap, serial, chunks, draft, request, player>> /\ event' = "late-grant"

\* code: ui/src/features/voice/audio-note.ts:196
\* words: The first chunk, even silence, starts recording; later chunks can always accumulate.
BufferChunk ==
  /\ cap \in {"opening", "recording"} /\ cap' = "recording" /\ chunks' = chunks + 1
  /\ UNCHANGED <<serial, stale, draft, request, player>> /\ event' = "chunk"

\* code: ui/src/features/voice/audio-note.ts:180
\* words: Keeping nonempty capture appends one fresh clip after all previous clips.
Stop ==
  /\ cap = "recording" /\ cap' = "idle" /\ chunks' = 0 /\ draft' = draft \cup {serial}
  /\ UNCHANGED <<serial, stale, request, player>> /\ event' = "stop"

\* code: ui/src/features/voice/audio-note.ts:336
\* words: Remove one clip, cancelling its own preview without discarding its neighbors.
Remove ==
  /\ cap = "idle"
  /\ \E clip \in draft :
       /\ draft' = draft \ {clip}
       /\ playback' = IF playback \in Preview /\ selected = clip THEN "still" ELSE playback
       /\ selected' = IF playback \in Preview /\ selected = clip THEN 0 ELSE selected
  /\ UNCHANGED <<cap, serial, stale, chunks, request>> /\ event' = "remove"

\* code: ui/src/features/voice/AudioNoteDraft.tsx:82
PreviewPlayback ==
  /\ cap = "idle" /\ selected' \in draft /\ playback' = "draftLoad"
  /\ UNCHANGED <<capture, request>> /\ event' = "play-preview"

\* code: ui/src/features/voice/audio-note.ts:344
\* words: A changed home clears every draft and invalidates the previous send owner.
ChangeHome ==
  /\ cap' = "idle" /\ chunks' = 0 /\ draft' = {} /\ UNCHANGED serial
  /\ stale' \in (IF cap \in {"permission", "opening"} THEN {stale, serial} ELSE {stale})
  /\ job' = "idle" /\ batch' = {} /\ cache' = {} /\ delivered' = {} /\ UNCHANGED retired
  /\ staleSend' = (staleSend \/ job # "idle")
  /\ playback' = "still" /\ selected' = 0 /\ event' = "home"

\* code: ui/src/features/voice/audio-note-state.ts:94
LateSend ==
  /\ staleSend /\ staleSend' = FALSE /\ UNCHANGED <<capture, job, batch, cache, delivered, retired, player>>
  /\ event' = "late-send"

\* code: ui/src/features/voice/audio-note-state.ts:89
\* words: Explicit send takes the whole ordered batch and cancels the draft preview.
Send ==
  /\ cap = "idle" /\ job = "idle" /\ draft # {}
  /\ job' = "saving" /\ batch' = draft /\ draft' = {}
  /\ playback' = IF playback \in Preview THEN "still" ELSE playback
  /\ selected' = IF playback \in Preview THEN 0 ELSE selected
  /\ UNCHANGED <<cap, serial, stale, chunks, cache, delivered, retired, staleSend>> /\ event' = "send"

Pending == batch \ cache
FirstPending(clip) == clip \in Pending /\ \A other \in Pending : clip <= other

\* code: ui/src/features/voice/audio-message.ts:38
\* words: The next uncached clip is saved locally. Cached successes need no repeat write.
SaveLocal ==
  /\ job = "saving"
  /\ \E clip \in Pending : FirstPending(clip) /\ cache' = cache \cup {clip}
  /\ UNCHANGED <<capture, job, batch, delivered, retired, staleSend, player>> /\ event' = "save"

\* code: ui/src/features/voice/audio-message.ts:45
\* words: After every save succeeds, offer one chat message with all pointers in capture order.
BeginHandoff ==
  /\ job = "saving" /\ Pending = {} /\ job' = "chat"
  /\ UNCHANGED <<capture, batch, cache, delivered, retired, staleSend, player>> /\ event' = "chat"

Release == job' = "idle" /\ batch' = {}

\* code: ui/src/features/chat/chat-store.ts:219
ChatAccept ==
  /\ job = "chat" /\ Release /\ delivered' = delivered \cup batch /\ retired' = retired \cup batch
  /\ UNCHANGED <<capture, cache, staleSend, player>> /\ event' = "handoff"

\* code: ui/src/features/hobkins/HobkinScreen.tsx:1086
\* words: A queued durable request that may have run must not restore the batch for another send.
ChatIndeterminate ==
  /\ job = "chat" /\ Release /\ retired' = retired \cup batch
  /\ UNCHANGED <<capture, cache, delivered, staleSend, player>> /\ event' = "indeterminate"

ReleaseAndRestore ==
  /\ Release /\ draft' = batch
  /\ UNCHANGED <<cap, serial, stale, chunks, cache, delivered, retired, staleSend, player>>

\* code: ui/src/features/voice/audio-message.ts:38
\* words: A failed save restores all the clips while retaining successful same-owner results.
RejectSave == job = "saving" /\ Pending # {} /\ ReleaseAndRestore /\ event' = "reject-save"

\* code: ui/src/features/chat/chat-store.ts:234
RejectChat == job = "chat" /\ ReleaseAndRestore /\ event' = "reject-chat"

\* code: ui/src/features/voice/AudioNotePlayback.tsx:28
ClipPlayback ==
  /\ selected' \in delivered /\ playback' = "clipLoad"
  /\ UNCHANGED <<capture, request>> /\ event' = "play-clip"

\* code: ui/src/features/chat/gloss-playback.ts:182
\* words: Only the still-current load can start output. Player backend and callback identity are separate.
Audible ==
  /\ playback \in {"clipLoad", "draftLoad"}
  /\ playback' = (IF playback = "draftLoad" THEN "draftPlay" ELSE "clipPlay")
  /\ UNCHANGED <<capture, request, selected>> /\ event' = "audible"

\* code: ui/src/features/chat/gloss-playback.ts:201
\* words: A row disappearing or being redrawn does not release the player.
Redraw == playback # "still" /\ UNCHANGED <<capture, request, player>> /\ event' = "redraw"

\* code: ui/src/features/chat/gloss-playback.ts:116
Silence ==
  /\ playback # "still" /\ playback' = "still" /\ selected' = 0
  /\ UNCHANGED <<capture, request>> /\ event' = "silence"

Next == Start \/ Grant \/ Fail \/ Cancel \/ LateGrant \/ BufferChunk \/ Stop \/ Remove \/ PreviewPlayback
        \/ ChangeHome \/ LateSend \/ Send \/ SaveLocal \/ BeginHandoff \/ ChatAccept \/ ChatIndeterminate
        \/ RejectSave \/ RejectChat \/ ClipPlayback \/ Audible \/ Redraw \/ Silence
Spec == Init /\ [][Next]_vars

Refusable == {"reject-save", "reject-chat"}
TypeOK ==
  /\ cap \in {"idle", "permission", "opening", "recording"} /\ chunks \in Nat
  /\ serial \in Nat /\ stale \in Nat /\ staleSend \in BOOLEAN
  /\ draft \subseteq 1..serial /\ batch \subseteq 1..serial /\ cache \subseteq 1..serial
  /\ delivered \subseteq 1..serial /\ retired \subseteq 1..serial
  /\ job \in {"idle", "saving", "chat"}
  /\ playback \in Preview \cup ChatPlayback \cup {"still"} /\ selected \in 0..serial
  /\ event \in {"init", "start", "grant", "fail", "cancel", "late-grant", "chunk", "stop", "remove",
                "play-preview", "home", "late-send", "send", "save", "chat", "handoff", "indeterminate",
                "play-clip", "audible", "redraw", "silence"} \cup Refusable

CaptureSafe ==
  /\ stale <= serial
  /\ (chunks > 0) <=> (cap = "recording")
  /\ cap # "idle" => (stale < serial /\ serial \notin (draft \cup cache \cup retired))
  /\ job # "idle" => (cap = "idle" /\ draft = {})

HandoffSafe ==
  /\ (job = "idle") = (batch = {})
  /\ job = "chat" => batch \subseteq cache
  /\ delivered \subseteq (cache \cap retired)
  /\ (draft \cup batch) \cap retired = {}

PlaybackSafe ==
  /\ playback \in Preview => (selected \in draft /\ cap = "idle")
  /\ playback \in ChatPlayback => selected \in delivered
  /\ playback = "still" => selected = 0

Inv == TypeOK /\ CaptureSafe /\ HandoffSafe /\ PlaybackSafe
\* Limit only TLC exploration, not Next or the TLAPS theorem.
SmallRun == serial <= 3 /\ chunks <= 2

Safeguards ==
  /\ event' = "start" => (cap = "idle" /\ job = "idle" /\ UNCHANGED draft /\ player' = DropPreview)
  /\ event' \in {"fail", "cancel", "late-grant", "chunk", "late-send"} => UNCHANGED draft
  /\ event' = "chunk" => (cap' = "recording" /\ chunks' = chunks + 1 /\ UNCHANGED serial)
  /\ event' = "late-grant" => UNCHANGED <<cap, serial, chunks, request, player>>
  /\ event' = "stop" => (chunks > 0 /\ draft' = draft \cup {serial} /\ \A clip \in draft : clip < serial)
  /\ event' = "remove" =>
       \E clip \in draft :
         /\ draft' = draft \ {clip}
         /\ player' = IF playback \in Preview /\ selected = clip THEN IdlePlayer ELSE player
  /\ job = "idle" /\ job' # "idle" =>
       (event' = "send" /\ cap = "idle" /\ batch' = draft /\ draft' = {} /\ player' = DropPreview)
  /\ cache' \ cache # {} =>
       /\ job = "saving" /\ UNCHANGED batch
       /\ \E clip \in Pending : FirstPending(clip) /\ cache' = cache \cup {clip}
  /\ job # "chat" /\ job' = "chat" =>
       (job = "saving" /\ UNCHANGED batch /\ batch # {} /\ batch \subseteq cache /\ batch \cap retired = {})
  /\ delivered' \ delivered # {} => (job = "chat" /\ delivered' = delivered \cup batch /\ batch \subseteq cache)
  /\ event' = "indeterminate" => (job' = "idle" /\ batch' = {} /\ UNCHANGED <<draft, delivered>>)
  /\ event' \in Refusable => (job' = "idle" /\ draft' = batch /\ UNCHANGED <<cache, delivered, retired>>)
  /\ event' = "home" => (cap' = "idle" /\ job' = "idle" /\ draft' = {} /\ batch' = {} /\ cache' = {})
  /\ retired \subseteq retired'
  /\ event' = "redraw" => UNCHANGED player
  /\ event' = "late-send" => UNCHANGED <<capture, job, batch, cache, delivered, retired, player>>

TransitionSafety == [][Safeguards]_vars

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, CaptureSafe, HandoffSafe, PlaybackSafe, Preview, ChatPlayback, IdlePlayer, player, Refusable

LEMMA Inductive == Inv /\ [Next]_vars => Inv' /\ [Safeguards]_vars
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ [Safeguards]_vars
  OBVIOUS
<1> USE DEF Inv, TypeOK, CaptureSafe, HandoffSafe, PlaybackSafe, Preview, ChatPlayback, IdlePlayer,
            DropPreview, Refusable, Pending, FirstPending, Safeguards, vars, capture, request, player
<1>1. CASE Start
  BY <1>1, SMT DEF Start
<1>2. CASE Grant
  BY <1>2, SMT DEF Grant
<1>3. CASE Fail
  BY <1>3, SMT DEF Fail, DiscardCapture
<1>4. CASE Cancel
  BY <1>4, SMT DEF Cancel, DiscardCapture
<1>5. CASE LateGrant
  BY <1>5, SMT DEF LateGrant
<1>6. CASE BufferChunk
  BY <1>6, SMT DEF BufferChunk
<1>7. CASE Stop
  BY <1>7, SMT DEF Stop
<1>8. CASE Remove
  BY <1>8, SMT DEF Remove
<1>9. CASE PreviewPlayback
  BY <1>9, SMT DEF PreviewPlayback
<1>10. CASE ChangeHome
  BY <1>10, SMT DEF ChangeHome
<1>11. CASE LateSend
  BY <1>11, SMT DEF LateSend
<1>12. CASE Send
  BY <1>12, SMT DEF Send
<1>13. CASE SaveLocal
  BY <1>13, SMT DEF SaveLocal
<1>14. CASE BeginHandoff
  BY <1>14, SMT DEF BeginHandoff
<1>15. CASE ChatAccept
  BY <1>15, SMT DEF ChatAccept, Release
<1>16. CASE ChatIndeterminate
  BY <1>16, SMT DEF ChatIndeterminate, Release
<1>17. CASE RejectSave
  BY <1>17, SMT DEF RejectSave, ReleaseAndRestore, Release
<1>18. CASE RejectChat
  BY <1>18, SMT DEF RejectChat, ReleaseAndRestore, Release
<1>19. CASE ClipPlayback
  BY <1>19, SMT DEF ClipPlayback
<1>20. CASE Audible
  BY <1>20, SMT DEF Audible
<1>21. CASE Redraw
  BY <1>21, SMT DEF Redraw
<1>22. CASE Silence
  BY <1>22, SMT DEF Silence
<1>23. CASE UNCHANGED vars
  BY <1>23, SMT
<1>24. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12,
     <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19, <1>20, <1>21, <1>22, <1>23 DEF Next

THEOREM Safety == Spec => []Inv /\ TransitionSafety
<1>1. Spec => []Inv
  BY Initial, Inductive, PTL DEF Spec
<1>2. QED
  BY <1>1, Inductive, PTL DEF Spec, TransitionSafety
====
