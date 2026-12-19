---- MODULE MicReady ----
\* models: ui/src/features/voice/audio-note.ts, ui/src/features/voice/audio.ts, ui/src/features/voice/AudioNoteDraft.tsx, ui/src/app/ChatHeader.tsx, ui/src/features/chat/Composer.tsx
\* words: Only a returning audio conversation may prewarm one live graph; Record owns only fresh PCM and Off keeps capture one-shot.
EXTENDS Naturals, TLAPS

\* One conversation's preference in one home. A detour can revoke the
\* device without resetting the preference. A cold gesture is a boundary
\* event here: its one-shot capture, window holds, draft storage and upload
\* are modeled separately. Each warm lease has at most one graph, with the
\* same abstract identity as its stream. A retained frame witnesses its
\* graph, take generation and whether its whole PCM is after the take cut.
\* That timing bit abstracts worklet arming and the fallback sample-time
\* cut (possibly a suffix of an input chunk); sample values and count are
\* not stored.
\* A stale completion can arrive after closure or even after a new lease.
\* event distinguishes steps, including input-only events, for TLC coverage;
\* it never controls a transition. committed witnesses the most recent
\* handoff in this home, not a draft or an audio buffer. Close keeps only an
\* ready, admitted, nonempty take, unless Cancel or a home reset discarded it.
CONSTANTS LeaseLimit, TakeLimit
VARIABLES eligible, preference, optedIn, lease, pending, stream, graph, admitted,
          observed, takeSerial, take, retained, retainedGraph, retainedAfterCut, committed, event
leaseState == <<optedIn, lease, stream, graph, admitted, observed>>
frameState == <<retained, retainedGraph, retainedAfterCut>>
takeState == <<takeSerial, take, frameState>>
vars == <<eligible, preference, leaseState, pending, takeState, committed, event>>

WarmReady == optedIn /\ graph # 0 /\ admitted /\ observed
Ready == WarmReady /\ take = 0
PreservingCloses == {"off", "covered", "failed"}
EndEvents == {"keep", "discard", "cancel"}
CloseEvents == PreservingCloses \cup {"home"} \cup EndEvents
OpenEvents == {"entry-warm", "enable", "record-and-warm"}
RecordEvents == {"record-pending", "record-warming", "record-ready"}
Events == CloseEvents \cup OpenEvents \cup RecordEvents \cup
          {"init", "cold-record", "grant", "install-graph", "dispose-grant", "admit",
           "drop-admission", "observe", "drop-probe", "retain", "drop-frame", "eligible", "blur", "send"}

Init ==
  /\ eligible = FALSE /\ preference = "new"
  /\ optedIn = FALSE /\ lease = 0 /\ pending = {} /\ stream = 0 /\ graph = 0
  /\ admitted = FALSE /\ observed = FALSE /\ takeSerial = 0 /\ take = 0
  /\ retained = 0 /\ retainedGraph = 0 /\ retainedAfterCut = FALSE
  /\ committed = 0 /\ event = "init"

RequestWarm ==
  /\ ~optedIn
  /\ preference' = "available"
  /\ optedIn' = TRUE /\ lease' = lease + 1 /\ pending' = pending \cup {lease'}
  /\ UNCHANGED <<stream, graph, admitted, observed, committed>>

ClearFrame == retained' = 0 /\ retainedGraph' = 0 /\ retainedAfterCut' = FALSE
ClearTake == take' = 0 /\ ClearFrame
NewTake == takeSerial' = takeSerial + 1 /\ take' = takeSerial' /\ ClearFrame

\* code: ui/src/features/voice/audio-note.ts:95
\* words: Only a conversation with a previous Record gesture and no explicit Off may resume standby.
EnterAndWarm ==
  /\ eligible' = TRUE /\ preference = "available"
  /\ RequestWarm /\ UNCHANGED takeState /\ event' = "entry-warm"

\* code: ui/src/features/voice/AudioNoteDraft.tsx:47
\* words: Explicit Header On can request a stream even after Off or device loss.
Enable ==
  /\ eligible /\ preference # "new" /\ UNCHANGED eligible /\ RequestWarm
  /\ UNCHANGED takeState /\ event' = "enable"

\* code: ui/src/features/voice/audio-note.ts:224
\* words: Record opens a take and a lease without a prior toggle; after loss a new Record gesture can rearm.
RecordAndWarm ==
  /\ eligible /\ UNCHANGED eligible /\ RequestWarm
  /\ preference # "off" /\ NewTake /\ event' = "record-and-warm"

\* code: ui/src/features/voice/audio-note.ts:233
\* words: One-shot Record after Off does not open a warm lease.
ColdRecord ==
  /\ eligible /\ ~optedIn /\ preference = "off"
  /\ UNCHANGED <<eligible, preference, leaseState, pending, takeState, committed>>
  /\ event' = "cold-record"

\* code: ui/src/features/voice/audio.ts:839
\* words: Adopt only the grant for the still-current warm lease.
Grant ==
  /\ optedIn /\ lease \in pending /\ stream = 0
  /\ pending' = pending \ {lease} /\ stream' = lease
  /\ UNCHANGED <<eligible, preference, optedIn, lease, graph, admitted, observed, takeState, committed>>
  /\ event' = "grant"

\* code: ui/src/features/voice/audio.ts:848
\* words: Install the current lease's processing graph once, even when Record already owns a take.
InstallGraph ==
  /\ optedIn /\ stream # 0 /\ graph = 0 /\ graph' = stream
  /\ UNCHANGED <<eligible, preference, optedIn, lease, pending, stream, admitted, observed, takeState, committed>>
  /\ event' = "install-graph"

\* code: ui/src/features/voice/audio.ts:835
\* words: An obsolete grant is stopped without attaching it to the current lease.
DisposeGrant ==
  \E id \in pending :
     /\ ~(optedIn /\ id = lease)
     /\ pending' = pending \ {id}
     /\ UNCHANGED <<eligible, preference, leaseState, takeState, committed>>
     /\ event' = "dispose-grant"

\* code: ui/src/features/voice/audio-note.ts:148
\* words: Admission can complete before or after the stream grant or first PCM.
Admit ==
  /\ optedIn /\ ~admitted /\ admitted' = TRUE
  /\ UNCHANGED <<eligible, preference, optedIn, lease, pending, stream, graph, observed, takeState, committed>>
  /\ event' = "admit"

\* code: ui/src/features/voice/audio-note.ts:106
\* words: Ignore a protection completion after its lease was invalidated.
DropAdmission ==
  \E id \in 1..lease :
     /\ ~(optedIn /\ id = lease)
     /\ UNCHANGED <<eligible, preference, leaseState, pending, takeState, committed>>
     /\ event' = "drop-admission"

CurrentProbe(g, nonzero) == optedIn /\ g = graph /\ graph # 0 /\ nonzero /\ ~observed

\* code: ui/src/features/voice/audio-note.ts:120
\* words: Nonzero input can prove readiness before or during a take; a probe itself never retains PCM.
ObservePcm ==
  \E g \in 1..lease, nonzero \in BOOLEAN :
     /\ CurrentProbe(g, nonzero) /\ observed' = TRUE
     /\ UNCHANGED <<eligible, preference, optedIn, lease, pending, stream, graph, admitted, takeState, committed>>
     /\ event' = "observe"

\* code: ui/src/features/voice/audio-note.ts:106
\* words: Silence and stale probes do not prove input on the current graph.
DropProbe ==
  \E g \in 1..lease, nonzero \in BOOLEAN :
     /\ ~CurrentProbe(g, nonzero)
     /\ UNCHANGED <<eligible, preference, leaseState, pending, takeState, committed>>
     /\ event' = "drop-probe"

OpenTake ==
  /\ optedIn /\ take = 0 /\ eligible /\ NewTake
  /\ UNCHANGED <<eligible, preference, leaseState, pending, committed>>

\* code: ui/src/features/voice/audio-note.ts:265
\* words: Record opens an empty take immediately, retaining the same pending grant.
RecordPendingGrant == OpenTake /\ stream = 0 /\ event' = "record-pending"

\* code: ui/src/features/voice/audio-note.ts:265
\* words: Record during setup, admission or probing also opens a take immediately without replacing the lease.
RecordWarming == OpenTake /\ stream # 0 /\ ~WarmReady /\ event' = "record-warming"

\* code: ui/src/features/voice/audio-note.ts:265
\* words: Record on a ready graph starts a fresh take, not a new device or graph.
RecordReady == OpenTake /\ Ready /\ event' = "record-ready"

CurrentFrame(g, id, afterCut) ==
  optedIn /\ graph # 0 /\ g = graph /\ take # 0 /\ id = take /\ afterCut

\* code: ui/src/features/voice/audio-note.ts:125
\* words: Only current graph PCM sampled wholly within the current take can enter its private buffer.
RetainFrame ==
  \E g \in 1..lease, id \in 0..takeSerial, afterCut \in BOOLEAN :
     /\ CurrentFrame(g, id, afterCut)
     /\ retained' = id /\ retainedGraph' = g /\ retainedAfterCut' = afterCut
     /\ UNCHANGED <<eligible, preference, leaseState, pending, takeSerial, take, committed>>
     /\ event' = "retain"

\* code: ui/src/features/voice/audio.ts:522
\* words: An idle, old-generation or pre-cut worklet/fallback chunk cannot populate a take.
DropFrame ==
  \E g \in 1..lease, id \in 0..takeSerial, afterCut \in BOOLEAN :
     /\ ~CurrentFrame(g, id, afterCut)
     /\ UNCHANGED <<eligible, preference, leaseState, pending, takeState, committed>>
     /\ event' = "drop-frame"

CloseWarm ==
  /\ optedIn' = FALSE /\ stream' = 0 /\ graph' = 0 /\ admitted' = FALSE /\ observed' = FALSE /\ ClearTake
  /\ UNCHANGED <<lease, pending, takeSerial>>

EndTake ==
  /\ take # 0 /\ UNCHANGED <<eligible, preference>>
  /\ IF WarmReady THEN
        /\ ClearTake
        /\ UNCHANGED <<leaseState, pending, takeSerial>>
     ELSE CloseWarm

CanKeep == WarmReady /\ retained # 0

\* code: ui/src/features/voice/audio-note.ts:172
\* words: Stop hands off admitted, nonempty audio and leaves the same stream and graph live.
StopWithAudio == EndTake /\ CanKeep /\ committed' = retained /\ event' = "keep"

\* code: ui/src/features/voice/audio-note.ts:179
\* words: Empty Stop hands off nothing; a lease that never warmed is released.
StopWithoutAudio == EndTake /\ ~CanKeep /\ UNCHANGED committed /\ event' = "discard"

\* code: ui/src/features/voice/audio-note.ts:295
\* words: Cancel discards the take, releasing any incomplete lease but preserving a warmed graph.
Cancel == EndTake /\ UNCHANGED committed /\ event' = "cancel"

Handoff == IF CanKeep THEN retained ELSE committed

\* code: ui/src/features/voice/audio-note.ts:65
\* words: Explicit Off releases the stream and latches the choice for this conversation.
TurnOff ==
  /\ optedIn /\ CloseWarm /\ UNCHANGED eligible /\ preference' = "off"
  /\ committed' = Handoff /\ event' = "off"

\* code: ui/src/features/voice/audio-note.ts:106
\* words: Leaving chat, hiding the page or a conflicting mic revokes the lease, not the preference.
LoseEligibility ==
  /\ eligible /\ eligible' = FALSE /\ CloseWarm /\ UNCHANGED preference
  /\ committed' = Handoff /\ event' = "covered"

\* code: ui/src/features/voice/audio-note.ts:311
\* words: Changing home clears the lease, handoff, and sticky preference.
ChangeHome ==
  /\ CloseWarm /\ eligible' = FALSE /\ preference' = "new"
  /\ committed' = 0 /\ event' = "home"

\* code: ui/src/features/voice/audio-note.ts:103
\* words: Failure or loss of the microphone closes the warm lease without a retry.
Fail ==
  /\ optedIn /\ CloseWarm /\ UNCHANGED <<eligible, preference>>
  /\ committed' = Handoff /\ event' = "failed"

\* code: ui/src/features/voice/audio-note.ts:93
\* words: New and explicitly disabled conversations stay cold when opened.
BecomeEligible ==
  /\ ~eligible /\ eligible' = TRUE
  /\ UNCHANGED <<preference, leaseState, pending, takeState, committed>> /\ event' = "eligible"

\* words: Focus alone is not eligibility; blur does not close the warm lease.
Blur ==
  /\ optedIn /\ UNCHANGED <<eligible, preference, leaseState, pending, takeState, committed>>
  /\ event' = "blur"

\* code: ui/src/features/chat/Composer.tsx:186
\* words: Sending a message does not release the ready lease or change the handoff witness.
Send ==
  /\ Ready /\ UNCHANGED <<eligible, preference, leaseState, pending, takeState, committed>>
  /\ event' = "send"

Next ==
  \/ EnterAndWarm \/ Enable \/ RecordAndWarm \/ ColdRecord \/ Grant \/ InstallGraph \/ DisposeGrant
  \/ Admit \/ DropAdmission
  \/ ObservePcm \/ DropProbe
  \/ RecordPendingGrant \/ RecordWarming \/ RecordReady \/ RetainFrame \/ DropFrame
  \/ StopWithAudio \/ StopWithoutAudio \/ Cancel
  \/ TurnOff \/ LoseEligibility \/ ChangeHome \/ Fail \/ BecomeEligible
  \/ Blur \/ Send
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ eligible \in BOOLEAN /\ preference \in {"new", "available", "off"}
  /\ optedIn \in BOOLEAN /\ lease \in Nat /\ pending \subseteq 1..lease
  /\ stream \in 0..lease /\ graph \in 0..lease /\ admitted \in BOOLEAN /\ observed \in BOOLEAN
  /\ takeSerial \in Nat /\ take \in 0..takeSerial /\ retained \in 0..takeSerial
  /\ retainedGraph \in 0..lease /\ retainedAfterCut \in BOOLEAN
  /\ committed \in 0..takeSerial /\ event \in Events

LeaseOwnership ==
  /\ optedIn => eligible /\ lease # 0
  /\ ~optedIn => stream = 0 /\ graph = 0 /\ ~admitted /\ ~observed /\ take = 0
  /\ stream # 0 => stream = lease /\ lease \notin pending
  /\ optedIn /\ stream = 0 => lease \in pending
  /\ graph # 0 => stream # 0 /\ graph = stream
  /\ observed => graph # 0

ConversationPreference == optedIn => preference = "available"

PrivateCurrentTake ==
  /\ take # 0 => optedIn /\ take = takeSerial
  /\ retained # 0 => CurrentFrame(retainedGraph, retained, retainedAfterCut)
  /\ retained = 0 => frameState = <<0, 0, FALSE>>

Inv == TypeOK /\ LeaseOwnership /\ ConversationPreference /\ PrivateCurrentTake

\* Step guarantees separate provisional PCM from admitted handoff and keep
\* ordinary chat activity from spending a gesture or replacing the device.
SafetyStep ==
  /\ (~optedIn /\ optedIn') =>
       event' \in OpenEvents /\ eligible' /\ lease' = lease + 1
  /\ event' = "entry-warm" => eligible' /\ preference = "available" /\ take' = 0
  /\ (preference = "new" /\ preference' # "new") => event' = "record-and-warm"
  /\ (stream' # 0 /\ stream' # stream) => event' = "grant" /\ stream = 0 /\ stream' = lease
  /\ (graph' # 0 /\ graph' # graph) => event' = "install-graph" /\ graph = 0 /\ graph' = stream
  /\ (~observed /\ observed') => event' = "observe" /\ CurrentProbe(graph, TRUE)
  /\ (take' # 0 /\ take' # take) =>
       /\ take' = takeSerial + 1 /\ frameState' = <<0, 0, FALSE>>
       /\ (event' = "record-and-warm" /\ preference # "off" /\ ~optedIn /\ optedIn')
          \/ (event' \in RecordEvents /\ optedIn /\ UNCHANGED <<leaseState, pending>>)
  /\ event' = "record-pending" => stream = 0
  /\ event' = "record-warming" => stream # 0 /\ ~WarmReady
  /\ event' = "record-ready" => Ready
  /\ (retained' # 0 /\ frameState' # frameState) =>
       event' = "retain" /\ CurrentFrame(retainedGraph', retained', retainedAfterCut') /\ take' = take
  /\ committed' # committed =>
       IF committed' = 0 THEN event' = "home"
       ELSE (event' = "keep" \/ event' \in PreservingCloses) /\ CanKeep /\ committed' = retained
  /\ event' \in PreservingCloses => ~optedIn' /\ committed' = Handoff
  /\ event' = "home" => committed' = 0 /\ preference' = "new" /\ ~eligible' /\ ~optedIn'
  /\ event' = "keep" => CanKeep /\ committed' = retained
  /\ event' \in {"cancel", "discard"} => UNCHANGED committed
  /\ event' \in {"drop-frame", "drop-probe", "drop-admission", "dispose-grant"} =>
       UNCHANGED <<eligible, preference, leaseState, takeState, committed>>
  /\ (optedIn /\ ~optedIn') => event' \in CloseEvents /\ stream' = 0 /\ graph' = 0 /\ ClearTake
  /\ event' \in EndEvents =>
       /\ take # 0 /\ ClearTake
       /\ IF WarmReady THEN Ready' /\ UNCHANGED leaseState ELSE ~optedIn'
  /\ (~eligible /\ eligible' /\ optedIn') => event' = "entry-warm"
  /\ event' = "off" => preference' = "off" /\ ~optedIn'
  /\ (preference = "off" /\ preference' # "off") => event' \in {"enable", "home"}
  /\ event' \in {"cold-record", "blur", "send"} =>
       UNCHANGED <<eligible, preference, leaseState, pending, takeState, committed>>
PrivacyAndLifecycle == [][SafetyStep]_vars

\* TLC explores bounded identities. The inductive proof below has no such bound.
Bound == lease <= LeaseLimit /\ takeSerial <= TakeLimit

LEMMA InitEstablishes == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, LeaseOwnership, ConversationPreference, PrivateCurrentTake,
             Events, OpenEvents, RecordEvents, CloseEvents, PreservingCloses, EndEvents, CurrentFrame, frameState

LEMMA StepPreserves == Inv /\ [Next]_vars => Inv' /\ [SafetyStep]_vars
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ [SafetyStep]_vars
  OBVIOUS
<1> USE DEF Inv, TypeOK, LeaseOwnership, ConversationPreference, PrivateCurrentTake,
            Events, OpenEvents, RecordEvents, CloseEvents, PreservingCloses, EndEvents, Handoff, CanKeep,
            SafetyStep, Ready, WarmReady, CurrentFrame, CurrentProbe, ClearTake, ClearFrame, frameState, vars
<1>1. CASE Enable
  BY <1>1, SMT DEF Enable, RequestWarm, leaseState, takeState
<1>2. CASE RecordAndWarm
  BY <1>2, SMT DEF RecordAndWarm, RequestWarm, NewTake, leaseState, takeState
<1>3. CASE ColdRecord
  BY <1>3, SMT DEF ColdRecord, leaseState, takeState
<1>4. CASE Grant
  BY <1>4, SMT DEF Grant, leaseState, takeState
<1>5. CASE DisposeGrant
  BY <1>5, SMT DEF DisposeGrant, leaseState, takeState
<1>6. CASE Admit
  BY <1>6, SMT DEF Admit, leaseState, takeState
<1>7. CASE DropAdmission
  BY <1>7, SMT DEF DropAdmission, leaseState, takeState
<1>8. CASE ObservePcm
  BY <1>8, SMT DEF ObservePcm, leaseState, takeState
<1>9. CASE DropProbe
  BY <1>9, SMT DEF DropProbe, leaseState, takeState
<1>10. CASE RecordPendingGrant
  BY <1>10, SMT DEF RecordPendingGrant, OpenTake, NewTake, leaseState, takeState
<1>11. CASE RetainFrame
  BY <1>11, SMT DEF RetainFrame, leaseState, takeState
<1>12. CASE DropFrame
  BY <1>12, SMT DEF DropFrame, leaseState, takeState
<1>13. CASE StopWithAudio
  BY <1>13, SMT DEF StopWithAudio, EndTake, CloseWarm, leaseState, takeState
<1>14. CASE StopWithoutAudio
  BY <1>14, SMT DEF StopWithoutAudio, EndTake, CloseWarm, leaseState, takeState
<1>15. CASE Cancel
  BY <1>15, SMT DEF Cancel, EndTake, CloseWarm, leaseState, takeState
<1>16. CASE TurnOff
  BY <1>16, SMT DEF TurnOff, CloseWarm, leaseState, takeState
<1>17. CASE LoseEligibility
  BY <1>17, SMT DEF LoseEligibility, CloseWarm, leaseState, takeState
<1>18. CASE ChangeHome
  BY <1>18, SMT DEF ChangeHome, CloseWarm, leaseState, takeState
<1>19. CASE Fail
  BY <1>19, SMT DEF Fail, CloseWarm, leaseState, takeState
<1>20. CASE BecomeEligible
  BY <1>20, SMT DEF BecomeEligible, leaseState, takeState
<1>21. CASE Blur
  BY <1>21, SMT DEF Blur, leaseState, takeState
<1>22. CASE Send
  BY <1>22, SMT DEF Send, leaseState, takeState
<1>23. CASE UNCHANGED vars
  BY <1>23, SMT DEF leaseState, takeState
<1>24. CASE EnterAndWarm
  BY <1>24, SMT DEF EnterAndWarm, RequestWarm, leaseState, takeState
<1>25. CASE InstallGraph
  BY <1>25, SMT DEF InstallGraph, leaseState, takeState
<1>26. CASE RecordWarming
  BY <1>26, SMT DEF RecordWarming, OpenTake, NewTake, leaseState, takeState
<1>27. CASE RecordReady
  BY <1>27, SMT DEF RecordReady, OpenTake, NewTake, leaseState, takeState
<1>28. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10,
     <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19, <1>20,
     <1>21, <1>22, <1>23, <1>24, <1>25, <1>26, <1>27 DEF Next

THEOREM AlwaysPrivate == Spec => []Inv /\ PrivacyAndLifecycle
  BY InitEstablishes, StepPreserves, PTL DEF Spec, PrivacyAndLifecycle
====
