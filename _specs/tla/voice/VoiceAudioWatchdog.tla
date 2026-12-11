---- MODULE VoiceAudioWatchdog ----
\* models: host/src/voice/bridge.ts
\* words: Voice Mode defers its upstream speech watchdog throughout continuous speech, caps soft rotations so proactive silence never fails the session, parks paused sessions across idle closes, and never flushes deliveries over active speaker playback.
EXTENDS Naturals, TLAPS
CONSTANTS MaxSoftRotations, MaxHardAttempts
ASSUME ConstantsOK ==
  /\ MaxSoftRotations \in Nat /\ MaxSoftRotations >= 1
  /\ MaxHardAttempts \in Nat /\ MaxHardAttempts >= 1

VARIABLES stream, paused, speaking, playbackActive, brainBusy, userTalking, watchdog, softRotations, hardAttempts, delivery, everCapped
vars == <<stream, paused, speaking, playbackActive, brainBusy, userTalking, watchdog, softRotations, hardAttempts, delivery, everCapped>>

TypeOK ==
  /\ stream \in {"ready", "reconnecting", "paused", "failed"}
  /\ paused \in BOOLEAN
  /\ speaking \in BOOLEAN
  /\ playbackActive \in BOOLEAN
  /\ brainBusy \in BOOLEAN
  /\ userTalking \in BOOLEAN
  /\ watchdog \in {"off", "deferring", "countdown"}
  /\ softRotations \in 0..MaxSoftRotations
  /\ hardAttempts \in 0..MaxHardAttempts
  /\ delivery \in {"none", "queued", "flushed"}
  /\ everCapped \in BOOLEAN

Init ==
  /\ stream = "ready"
  /\ paused = FALSE
  /\ speaking = FALSE
  /\ playbackActive = FALSE
  /\ brainBusy = FALSE
  /\ userTalking = FALSE
  /\ watchdog = "off"
  /\ softRotations = 0
  /\ hardAttempts = 0
  /\ delivery = "none"
  /\ everCapped = FALSE

\* code: host/src/voice/bridge.ts:839
\* words: Active user speech frames reset and defer the upstream silence countdown so continuous monologues never trigger mid-sentence reconnects.
SpeechFrame ==
  /\ stream = "ready" /\ ~paused
  /\ userTalking' = TRUE
  /\ watchdog' = IF ~speaking /\ ~playbackActive /\ ~brainBusy THEN "deferring" ELSE watchdog
  /\ UNCHANGED <<stream, paused, speaking, playbackActive, brainBusy, softRotations, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:864
\* words: Once user speech stops, a deferred watchdog enters post-speech silence countdown only while idle and ready.
SpeechStop ==
  /\ userTalking = TRUE
  /\ userTalking' = FALSE
  /\ watchdog' = IF stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive /\ ~brainBusy /\ watchdog = "deferring" THEN "countdown" ELSE "off"
  /\ UNCHANGED <<stream, paused, speaking, playbackActive, brainBusy, softRotations, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:834
\* words: Post-speech silence watchdog performs a soft rotation without burning hard reconnect attempts or crashing into error.
WatchdogFire ==
  /\ stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive /\ ~brainBusy /\ ~userTalking
  /\ watchdog = "countdown" /\ softRotations < MaxSoftRotations
  /\ stream' = "reconnecting"
  /\ watchdog' = "off"
  /\ softRotations' = softRotations + 1
  /\ UNCHANGED <<paused, speaking, playbackActive, brainBusy, userTalking, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:831
\* words: Once soft rotations reach MaxSoftRotations (for example under intentional proactive silence), the watchdog disarms cleanly without failing the session.
WatchdogCapped ==
  /\ stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive /\ ~brainBusy /\ ~userTalking
  /\ watchdog = "countdown" /\ softRotations = MaxSoftRotations
  /\ watchdog' = "off"
  /\ everCapped' = TRUE
  /\ UNCHANGED <<stream, paused, speaking, playbackActive, brainBusy, userTalking, softRotations, hardAttempts, delivery>>

\* code: host/src/voice/bridge.ts:1329
\* words: Upstream assistant PCM audio resets soft watchdog rotations, clears any watchdog timer, and extends active speaker playback.
AudioChunk ==
  /\ stream = "ready" /\ ~paused
  /\ speaking' = TRUE
  /\ playbackActive' = TRUE
  /\ watchdog' = "off"
  /\ softRotations' = 0
  /\ UNCHANGED <<stream, paused, brainBusy, userTalking, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:1393
\* words: Provider turnComplete ends generation while speaker playback remains active until buffered 24 kHz PCM finishes draining.
TurnComplete ==
  /\ stream = "ready" /\ speaking = TRUE
  /\ speaking' = FALSE
  /\ watchdog' = "off"
  /\ softRotations' = 0
  /\ UNCHANGED <<stream, paused, playbackActive, brainBusy, userTalking, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:696
\* words: Buffered speaker audio and its acoustic tail finish draining after generation completes.
PlaybackDrain ==
  /\ ~speaking /\ playbackActive = TRUE
  /\ playbackActive' = FALSE
  /\ UNCHANGED <<stream, paused, speaking, brainBusy, userTalking, watchdog, softRotations, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:1828
\* words: Starting a Luna brain turn counts as real upstream tool activity and disarms the speech watchdog while thinking.
BrainStart ==
  /\ stream = "ready" /\ ~paused /\ ~brainBusy
  /\ brainBusy' = TRUE
  /\ watchdog' = "off"
  /\ softRotations' = 0
  /\ UNCHANGED <<stream, paused, speaking, playbackActive, userTalking, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:1875
\* words: Completing a Luna brain turn queues its reply for quiet delivery.
BrainDone ==
  /\ brainBusy = TRUE
  /\ brainBusy' = FALSE
  /\ delivery' = "queued"
  /\ UNCHANGED <<stream, paused, speaking, playbackActive, userTalking, watchdog, softRotations, hardAttempts, everCapped>>

\* code: host/src/voice/bridge.ts:710
\* words: Proactive brain or agent deliveries flush only when ready, unpaused, quiet, and after speaker playback has drained.
FlushDelivery ==
  /\ stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive /\ ~userTalking
  /\ delivery = "queued"
  /\ delivery' = "flushed"
  /\ watchdog' = "off"
  /\ UNCHANGED <<stream, paused, speaking, playbackActive, brainBusy, userTalking, softRotations, hardAttempts, everCapped>>

\* code: host/src/voice/bridge.ts:1465
\* words: A hard upstream drop within budget schedules a reconnect and clears playback and watchdog state.
HardDisconnectRetry ==
  /\ stream = "ready" /\ hardAttempts < MaxHardAttempts
  /\ stream' = "reconnecting"
  /\ hardAttempts' = hardAttempts + 1
  /\ speaking' = FALSE
  /\ playbackActive' = FALSE
  /\ watchdog' = "off"
  /\ UNCHANGED <<paused, brainBusy, userTalking, softRotations, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:1468
\* words: Exhausting upstream idle closes while deliberately paused parks the session cleanly instead of entering error.
HardDisconnectParkPaused ==
  /\ stream = "ready" /\ paused /\ hardAttempts = MaxHardAttempts
  /\ stream' = "paused"
  /\ speaking' = FALSE
  /\ playbackActive' = FALSE
  /\ watchdog' = "off"
  /\ UNCHANGED <<paused, brainBusy, userTalking, softRotations, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:1476
\* words: Exhausting hard reconnect attempts while unpaused transitions the session to terminal failure.
HardDisconnectFail ==
  /\ stream = "ready" /\ ~paused /\ hardAttempts = MaxHardAttempts
  /\ stream' = "failed"
  /\ speaking' = FALSE
  /\ playbackActive' = FALSE
  /\ watchdog' = "off"
  /\ UNCHANGED <<paused, brainBusy, userTalking, softRotations, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:1287
\* words: Upstream setupComplete restores readiness without resetting soft watchdog rotation count so the soft cap remains bounded.
SetupComplete ==
  /\ stream = "reconnecting"
  /\ stream' = "ready"
  /\ watchdog' = "off"
  /\ UNCHANGED <<paused, speaking, playbackActive, brainBusy, userTalking, softRotations, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:910
\* words: Pausing halts playback, clears user speech and watchdog timers, and prevents failure on idle closes.
Pause ==
  /\ ~paused /\ stream \in {"ready", "reconnecting"}
  /\ paused' = TRUE
  /\ speaking' = FALSE
  /\ playbackActive' = FALSE
  /\ userTalking' = FALSE
  /\ watchdog' = "off"
  /\ UNCHANGED <<stream, brainBusy, softRotations, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:921
\* words: Unpausing resets the hard reconnect budget and reconnects a parked stream cleanly.
Unpause ==
  /\ paused /\ stream \in {"ready", "reconnecting", "paused"}
  /\ paused' = FALSE
  /\ hardAttempts' = 0
  /\ watchdog' = "off"
  /\ stream' = IF stream = "paused" THEN "reconnecting" ELSE stream
  /\ UNCHANGED <<speaking, playbackActive, brainBusy, userTalking, softRotations, delivery, everCapped>>

Next ==
  \/ SpeechFrame
  \/ SpeechStop
  \/ WatchdogFire
  \/ WatchdogCapped
  \/ AudioChunk
  \/ TurnComplete
  \/ PlaybackDrain
  \/ BrainStart
  \/ BrainDone
  \/ FlushDelivery
  \/ HardDisconnectRetry
  \/ HardDisconnectParkPaused
  \/ HardDisconnectFail
  \/ SetupComplete
  \/ Pause
  \/ Unpause

Spec == Init /\ [][Next]_vars

\* words: The speech watchdog is only armed while ready, unpaused, silent from speakers, and not running a brain turn; countdown requires the user to have stopped speaking.
WatchdogSafe ==
  /\ watchdog = "deferring" => (stream = "ready" /\ ~paused /\ userTalking /\ ~speaking /\ ~playbackActive /\ ~brainBusy)
  /\ watchdog = "countdown" => (stream = "ready" /\ ~paused /\ ~userTalking /\ ~speaking /\ ~playbackActive /\ ~brainBusy)

\* words: Playback and pause state remain mutually coherent across disconnects, turns, and parking.
PlaybackAndPauseSafe ==
  /\ speaking => (playbackActive /\ stream = "ready" /\ ~paused)
  /\ playbackActive => (stream = "ready" /\ ~paused)
  /\ stream = "paused" => paused
  /\ paused => (~speaking /\ ~playbackActive /\ ~userTalking /\ watchdog = "off")

\* words: Soft watchdog rotations and hard reconnect attempts stay bounded, and terminal failure occurs only when unpaused after exhausting hard retries.
FailureBounds ==
  /\ softRotations <= MaxSoftRotations
  /\ hardAttempts <= MaxHardAttempts
  /\ stream = "failed" => (hardAttempts = MaxHardAttempts /\ ~paused /\ ~speaking /\ ~playbackActive /\ watchdog = "off")

Inv ==
  /\ TypeOK
  /\ WatchdogSafe
  /\ PlaybackAndPauseSafe
  /\ FailureBounds

\* The speech watchdog never fires while the user is still speaking, audio is playing, or Luna is thinking.
NeverDisconnectMidSpeech ==
  [][WatchdogFire => (~userTalking /\ ~speaking /\ ~playbackActive /\ ~brainBusy)]_vars

\* Soft watchdog rotations never fail the session or consume hard reconnect attempts.
SoftWatchdogNeverFails ==
  [][WatchdogFire => (stream' # "failed" /\ hardAttempts' = hardAttempts)]_vars

\* A paused session never enters terminal failure.
PausedNeverFails ==
  [][paused => stream' # "failed"]_vars

\* Proactive deliveries never flush while assistant playback is draining or the user is speaking.
NoDeliveryOverPlayback ==
  [][FlushDelivery => (stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive /\ ~userTalking)]_vars

LEMMA InitHolds == Init => Inv
  BY ConstantsOK, SMT DEF Init, Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE SpeechFrame
  BY <1>1, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, SpeechFrame
<1>2. CASE SpeechStop
  BY <1>2, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, SpeechStop
<1>3. CASE WatchdogFire
  BY <1>3, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, WatchdogFire
<1>4. CASE WatchdogCapped
  BY <1>4, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, WatchdogCapped
<1>5. CASE AudioChunk
  BY <1>5, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, AudioChunk
<1>6. CASE TurnComplete
  BY <1>6, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, TurnComplete
<1>7. CASE PlaybackDrain
  BY <1>7, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, PlaybackDrain
<1>8. CASE BrainStart
  BY <1>8, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, BrainStart
<1>9. CASE BrainDone
  BY <1>9, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, BrainDone
<1>10. CASE FlushDelivery
  BY <1>10, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, FlushDelivery
<1>11. CASE HardDisconnectRetry
  BY <1>11, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, HardDisconnectRetry
<1>12. CASE HardDisconnectParkPaused
  BY <1>12, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, HardDisconnectParkPaused
<1>13. CASE HardDisconnectFail
  BY <1>13, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, HardDisconnectFail
<1>14. CASE SetupComplete
  BY <1>14, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, SetupComplete
<1>15. CASE Pause
  BY <1>15, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, Pause
<1>16. CASE Unpause
  BY <1>16, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, Unpause
<1>17. CASE UNCHANGED vars
  BY <1>17 DEF Inv, TypeOK, WatchdogSafe, PlaybackAndPauseSafe, FailureBounds, vars
<1>18. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec
====
