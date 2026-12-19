---- MODULE AudioCountdown ----
\* models: ui/src/features/voice/audio-note.ts, ui/src/features/voice/audio.ts, ui/public/voice-worklet.js
\* words: A graph earns countdown-free reuse only when a take crosses its fresh-input and host-admission gate.
EXTENDS Naturals, TLAPS

\* MicReady owns eligibility, lease policy, idle probing, and retries. This
\* take-level seam abstracts a granted stream and installed graph as one
\* delivery. A device identity starts with the request, even while permission
\* is pending; a take generation is installed at zero on that same engine.
\* Off affects parking only: a new one-shot still uses the same take protocol.
\* A receipt witnesses the first qualifying PCM, not a buffer, and the model
\* omits subsequent samples. The cut bit abstracts the worklet generation and
\* fallback sample-time cut. Admission is scoped to the held protection/device;
\* on standby its delivery to a take may wait for MicReady's probe as well.
\* "speak" denotes recording after a first-use cue even after the badge fades;
\* "recording" denotes a repeat without the badge. A one-shot can cross the
\* same gate but can never park its cued engine.
\* Callback arguments are nondeterministic (including previous identities),
\* so a callback may arrive after a close or after a replacement starts.
\* event labels distinguish no-op deliveries for TLC coverage only.
CONSTANTS DeviceLimit, TakeLimit
VARIABLES device, requested, graph, off, admitted, cued,
          serial, phase, armed, receipt, handoff, event
mic == <<device, requested, graph, admitted, cued>>
take == <<serial, phase, armed, receipt>>
vars == <<mic, off, take, handoff, event>>
EmptyReceipt == <<0, 0, FALSE, FALSE>>
LiveReceipt == receipt = <<graph, armed, TRUE, TRUE>>
Counting == {"3", "2", "1"}
Recording == {"speak", "recording"}
DropEvents == {"old-tick", "old-grant", "old-admission", "ignored-pcm"}
CloseEvents == {"off", "fail", "exit", "home"}
Events == DropEvents \cup CloseEvents \cup
          {"init", "prewarm", "cold-press", "first-press", "reuse-press", "grant", "admit",
           "tick-2", "tick-1", "arm", "input", "stop", "cancel"}

Init ==
  /\ device = 0 /\ requested = FALSE /\ graph = 0 /\ off = FALSE /\ admitted = FALSE /\ cued = FALSE
  /\ serial = 0 /\ phase = "idle" /\ armed = 0 /\ receipt = EmptyReceipt
  /\ handoff = 0 /\ event = "init"

Request ==
  /\ ~requested /\ device' = device + 1 /\ requested' = TRUE
  /\ UNCHANGED <<graph, admitted, cued>>

Countdown ==
  /\ phase = "idle" /\ serial' = serial + 1
  /\ phase' = "3" /\ armed' = 0 /\ receipt' = EmptyReceipt

\* code: ui/src/features/voice/audio-note.ts:151
\* words: Standby starts a device but does not qualify it to skip the first countdown.
Prewarm ==
  /\ phase = "idle" /\ Request /\ off' = FALSE
  /\ UNCHANGED <<take, handoff>> /\ event' = "prewarm"

\* code: ui/src/features/voice/audio-note.ts:278
\* A warm-capable cold press instead starts through openStandby at line 231.
\* words: Record requests cold input immediately, including one-shot input after Off.
ColdPress ==
  /\ Request /\ Countdown
  /\ UNCHANGED <<off, handoff>> /\ event' = "cold-press"

\* code: ui/src/features/voice/audio-note.ts:267
\* words: Opening or already prewarmed input still counts down for its first take.
FirstPress ==
  /\ requested /\ ~cued /\ Countdown
  /\ UNCHANGED <<mic, off, handoff>> /\ event' = "first-press"

\* code: ui/src/features/voice/audio-note.ts:268
\* words: A retained cued graph arms a new take on press without replacing the device or counting down again.
ReusePress ==
  /\ phase = "idle" /\ cued
  /\ serial' = serial + 1 /\ armed' = serial' /\ phase' = "wait" /\ receipt' = EmptyReceipt
  /\ UNCHANGED <<mic, off, handoff>> /\ event' = "reuse-press"

\* code: ui/src/features/voice/audio.ts:848
\* words: A grant installs only the currently requested engine's graph and does not move the countdown.
Grant ==
  \E g \in 1..device :
    /\ requested /\ g = device /\ graph = 0 /\ graph' = g
    /\ UNCHANGED <<device, requested, admitted, cued, off, take, handoff>> /\ event' = "grant"

\* code: ui/src/features/voice/audio.ts:835
DropGrant ==
  \E g \in 1..device :
    /\ ~requested \/ g # device
    /\ UNCHANGED <<mic, off, take, handoff>> /\ event' = "old-grant"

Tick(from, to) ==
  \E id \in 1..serial :
    /\ id = serial /\ phase = from /\ phase' = to
    /\ UNCHANGED <<mic, off, serial, armed, receipt, handoff>>

\* code: ui/src/features/voice/audio-note.ts:293
TickTwo == Tick("3", "2") /\ event' = "tick-2"

\* code: ui/src/features/voice/audio-note.ts:293
TickOne == Tick("2", "1") /\ event' = "tick-1"

\* code: ui/src/features/voice/audio-note.ts:303
\* words: At zero, arm a fresh generation on the existing engine even if its graph or host admission is still pending.
ArmAtZero ==
  \E id \in 1..serial :
    /\ id = serial /\ phase = "1" /\ phase' = "wait" /\ armed' = id
    /\ UNCHANGED <<mic, off, serial, receipt, handoff>> /\ event' = "arm"

\* code: ui/src/features/voice/audio-note.ts:291
DropTimer ==
  \E id \in 1..serial :
    /\ id # serial \/ phase \notin Counting
    /\ UNCHANGED <<mic, off, take, handoff>> /\ event' = "old-tick"

\* The second half of the two-way handshake publishes recording. There is no
\* implied progress if a timer, user-media grant, host, or real PCM never arrives.
\* code: ui/src/features/voice/audio-note.ts:319
Reveal(ready, sample) ==
  IF phase = "wait" /\ ready /\ sample # EmptyReceipt
  THEN phase' = (IF cued THEN "recording" ELSE "speak") /\ cued' = TRUE
  ELSE UNCHANGED <<phase, cued>>

\* code: ui/src/features/voice/audio-note.ts:152
Admit ==
  \E g \in 1..device :
    /\ requested /\ g = device /\ ~admitted /\ admitted' = TRUE
    /\ Reveal(TRUE, receipt)
    /\ UNCHANGED <<device, requested, graph, off, serial, armed, receipt, handoff>> /\ event' = "admit"

\* code: ui/src/features/voice/audio-note.ts:110
DropAdmission ==
  \E g \in 1..device :
    /\ ~requested \/ g # device
    /\ UNCHANGED <<mic, off, take, handoff>> /\ event' = "old-admission"

CurrentPcm(g, id, afterCut, nonzero) ==
  /\ requested /\ g = graph /\ g # 0
  /\ armed # 0 /\ id = armed /\ afterCut /\ (cued \/ nonzero)

\* code: ui/src/features/voice/audio-note.ts:200
\* words: The first-use gate needs nonzero post-cut PCM; repeats accept even silent PCM, but still from the current generation.
AcceptPcm ==
  \E g \in 1..device, id \in 0..serial, afterCut \in BOOLEAN, nonzero \in BOOLEAN :
    /\ receipt = EmptyReceipt /\ CurrentPcm(g, id, afterCut, nonzero)
    /\ receipt' = <<g, id, afterCut, nonzero>> /\ Reveal(admitted, receipt')
    /\ UNCHANGED <<device, requested, graph, off, admitted, serial, armed, handoff>> /\ event' = "input"

\* code: ui/src/features/voice/audio.ts:522
IgnorePcm ==
  \E g \in 1..device, id \in 0..serial, afterCut \in BOOLEAN, nonzero \in BOOLEAN :
    /\ ~CurrentPcm(g, id, afterCut, nonzero)
    /\ UNCHANGED <<mic, off, take, handoff>> /\ event' = "ignored-pcm"

ClearTake == phase' = "idle" /\ armed' = 0 /\ receipt' = EmptyReceipt /\ UNCHANGED serial
CloseDevice == requested' = FALSE /\ graph' = 0 /\ admitted' = FALSE /\ cued' = FALSE /\ UNCHANGED device
CanKeep == phase \in Recording /\ receipt # EmptyReceipt /\ admitted
KeepIfCued == handoff' = IF CanKeep THEN armed ELSE handoff

\* Parking policy is delegated to MicReady. A one-shot never parks, and
\* only a still-live admitted warm device is eligible to park. Closing always
\* clears its earned skip bit. No take exit can set the bit.
EndTake ==
  /\ phase # "idle" /\ ClearTake /\ UNCHANGED off
  /\ CloseDevice \/ (~off /\ graph # 0 /\ admitted /\ UNCHANGED mic)

\* code: ui/src/features/voice/audio-note.ts:323
Stop == EndTake /\ KeepIfCued /\ event' = "stop"

\* code: ui/src/features/voice/audio-note.ts:327
Cancel == EndTake /\ UNCHANGED handoff /\ event' = "cancel"

\* code: ui/src/features/voice/audio-note.ts:68
TurnOff == ClearTake /\ CloseDevice /\ off' = TRUE /\ KeepIfCued /\ event' = "off"

\* code: ui/src/features/voice/audio-note.ts:107
Fail ==
  /\ requested /\ ClearTake /\ CloseDevice
  /\ UNCHANGED off /\ KeepIfCued /\ event' = "fail"

\* A UI exit that only cancels a take but preserves standby is a Cancel.
\* code: ui/src/features/voice/audio-note.ts:61
ExitUi == ClearTake /\ CloseDevice /\ UNCHANGED off /\ KeepIfCued /\ event' = "exit"

\* code: ui/src/features/voice/audio-note.ts:341
ChangeHome == ClearTake /\ CloseDevice /\ off' = FALSE /\ handoff' = 0 /\ event' = "home"

Next ==
  \/ Prewarm \/ ColdPress \/ FirstPress \/ ReusePress \/ Grant \/ DropGrant
  \/ TickTwo \/ TickOne \/ ArmAtZero \/ DropTimer \/ Admit \/ DropAdmission \/ AcceptPcm \/ IgnorePcm
  \/ Stop \/ Cancel \/ TurnOff \/ Fail \/ ExitUi \/ ChangeHome
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ device \in Nat /\ serial \in Nat /\ armed \in 0..serial /\ handoff \in 0..serial
  /\ graph \in 0..device /\ receipt \in (0..device) \X (0..serial) \X BOOLEAN \X BOOLEAN
  /\ requested \in BOOLEAN /\ off \in BOOLEAN /\ admitted \in BOOLEAN /\ cued \in BOOLEAN
  /\ phase \in Counting \cup Recording \cup {"idle", "wait"} /\ event \in Events

TakeOwnership ==
  /\ requested => device # 0
  /\ ~requested => graph = 0 /\ ~admitted /\ ~cued /\ phase = "idle"
  /\ graph # 0 => graph = device
  /\ cued => graph # 0 /\ admitted
  /\ phase # "idle" => requested /\ serial # 0
  /\ phase \in Recording \cup {"wait"} => armed = serial
  /\ phase \in Counting \cup {"idle"} => armed = 0 /\ receipt = EmptyReceipt
  /\ receipt # EmptyReceipt =>
       graph # 0 /\ armed # 0 /\ (LiveReceipt \/ receipt = <<graph, armed, TRUE, FALSE>>)

SpeakGate ==
  /\ phase \in Recording => cued /\ admitted /\ receipt # EmptyReceipt
  /\ receipt # EmptyReceipt /\ (~cued \/ phase = "speak") => LiveReceipt
  /\ phase = "wait" => ~admitted \/ receipt = EmptyReceipt

Inv == TypeOK /\ TakeOwnership /\ SpeakGate

\* Transition checks distinguish an empty capture from a kept take and an
\* admission/PCM completion for this engine from stale timer/PCM deliveries.
Safety ==
  /\ serial' # serial =>
       /\ phase = "idle" /\ serial' = serial + 1 /\ receipt' = EmptyReceipt
       /\ IF cued THEN phase' = "wait" /\ armed' = serial' /\ UNCHANGED mic
          ELSE phase' = "3" /\ armed' = 0 /\ requested'
  /\ phase \in Counting /\ phase' # phase /\ phase' # "idle" =>
       /\ CASE phase = "3" -> phase' = "2"
            [] phase = "2" -> phase' = "1"
            [] OTHER -> phase' = "wait" /\ armed' = serial /\ receipt' = EmptyReceipt
       /\ UNCHANGED <<mic, serial, handoff>>
  /\ armed' # 0 /\ armed' # armed /\ serial' = serial => phase = "1" /\ phase' = "wait"
  /\ receipt' # EmptyReceipt /\ receipt' # receipt =>
       event' = "input" /\ armed' = armed /\ graph' = graph /\ phase = "wait"
  /\ phase \notin Recording /\ phase' \in Recording =>
       /\ phase = "wait" /\ armed' = armed /\ device' = device /\ admitted' /\ receipt' # EmptyReceipt
       /\ IF cued THEN phase' = "recording" ELSE phase' = "speak" /\ LiveReceipt'
  /\ ~cued /\ cued' => phase = "wait" /\ phase' = "speak" /\ device' = device
  /\ device' # device => device' = device + 1 /\ requested' /\ graph' = 0 /\ ~cued'
  /\ requested /\ ~requested' => ~cued' /\ armed' = 0 /\ receipt' = EmptyReceipt /\ phase' = "idle"
  /\ handoff' # handoff =>
       IF handoff' = 0 THEN event' = "home"
       ELSE CanKeep /\ handoff' = armed /\ phase' = "idle"
  /\ phase \in Counting \cup {"wait"} /\ phase' = "idle" => handoff' \in {handoff, 0}
  /\ event' \in CloseEvents => ~requested' /\ ~cued' /\ phase' = "idle"
  /\ event' = "cancel" => UNCHANGED handoff
  /\ event' \in DropEvents => UNCHANGED <<mic, off, take, handoff>>
CountdownSafety == [][Safety]_vars

\* TLC bounds the abstract identities; the proof has no identity bound.
Bound == device <= DeviceLimit /\ serial <= TakeLimit

LEMMA InitEstablishes == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, TakeOwnership, SpeakGate, EmptyReceipt, LiveReceipt,
             Counting, Recording, Events, DropEvents, CloseEvents

LEMMA StepPreserves == Inv /\ [Next]_vars => Inv' /\ [Safety]_vars
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ [Safety]_vars
  OBVIOUS
<1> USE DEF Inv, TypeOK, TakeOwnership, SpeakGate, Safety, EmptyReceipt, LiveReceipt,
            Counting, Recording, Events, DropEvents, CloseEvents, vars, mic, take
<1>1. CASE Prewarm
  BY <1>1, SMT DEF Prewarm, Request
<1>2. CASE ColdPress
  BY <1>2, SMT DEF ColdPress, Request, Countdown
<1>3. CASE FirstPress
  BY <1>3, SMT DEF FirstPress, Countdown
<1>4. CASE ReusePress
  BY <1>4, SMT DEF ReusePress
<1>5. CASE Grant
  BY <1>5, SMT DEF Grant
<1>6. CASE DropGrant
  BY <1>6, SMT DEF DropGrant
<1>7. CASE TickTwo
  BY <1>7, SMT DEF TickTwo, Tick
<1>8. CASE TickOne
  BY <1>8, SMT DEF TickOne, Tick
<1>9. CASE ArmAtZero
  BY <1>9, SMT DEF ArmAtZero
<1>10. CASE DropTimer
  BY <1>10, SMT DEF DropTimer
<1>11. CASE Admit
  BY <1>11, SMT DEF Admit, Reveal
<1>12. CASE DropAdmission
  BY <1>12, SMT DEF DropAdmission
<1>13. CASE AcceptPcm
  BY <1>13, SMT DEF AcceptPcm, CurrentPcm, Reveal
<1>14. CASE IgnorePcm
  BY <1>14, SMT DEF IgnorePcm
<1>15. CASE Stop
  BY <1>15, SMT DEF Stop, EndTake, ClearTake, CloseDevice, KeepIfCued, CanKeep
<1>16. CASE Cancel
  BY <1>16, SMT DEF Cancel, EndTake, ClearTake, CloseDevice
<1>17. CASE TurnOff
  BY <1>17, SMT DEF TurnOff, ClearTake, CloseDevice, KeepIfCued, CanKeep
<1>18. CASE Fail
  BY <1>18, SMT DEF Fail, ClearTake, CloseDevice, KeepIfCued, CanKeep
<1>19. CASE ExitUi
  BY <1>19, SMT DEF ExitUi, ClearTake, CloseDevice, KeepIfCued, CanKeep
<1>20. CASE ChangeHome
  BY <1>20, SMT DEF ChangeHome, ClearTake, CloseDevice, CanKeep
<1>21. CASE UNCHANGED vars
  BY <1>21, SMT
<1>22. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11,
     <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19, <1>20, <1>21 DEF Next

THEOREM AlwaysCountdownSafe == Spec => []Inv /\ CountdownSafety
  BY InitEstablishes, StepPreserves, PTL DEF Spec, CountdownSafety
====
