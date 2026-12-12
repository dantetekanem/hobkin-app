---- MODULE VoiceAudioWatchdog ----
\* models: host/src/voice/bridge.ts
\* words: Voice Mode defers its upstream speech watchdog throughout continuous speech, caps soft rotations so proactive silence never fails the session, parks paused sessions across idle closes, suppresses an interrupted active model turn until it truly ends without replaying audio or blinding the watchdog, and never flushes deliveries over active speaker playback or a suppressed turn.
EXTENDS Naturals, TLAPS
CONSTANTS MaxSoftRotations, MaxHardAttempts
ASSUME ConstantsOK ==
  /\ MaxSoftRotations \in Nat /\ MaxSoftRotations >= 1
  /\ MaxHardAttempts \in Nat /\ MaxHardAttempts >= 1

VARIABLES stream, paused, modelTurn, suppressed, speaking, playbackActive, brainBusy, userTalking, watchdog, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop
vars == <<stream, paused, modelTurn, suppressed, speaking, playbackActive, brainBusy, userTalking, watchdog, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

TypeOK ==
  /\ stream \in {"ready", "reconnecting", "paused", "failed"}
  /\ paused \in BOOLEAN
  /\ modelTurn \in BOOLEAN
  /\ suppressed \in BOOLEAN
  /\ speaking \in BOOLEAN
  /\ playbackActive \in BOOLEAN
  /\ brainBusy \in BOOLEAN
  /\ userTalking \in BOOLEAN
  /\ watchdog \in {"off", "deferring", "countdown"}
  /\ softRotations \in 0..MaxSoftRotations
  /\ hardAttempts \in 0..MaxHardAttempts
  /\ delivery \in {"none", "queued", "flushed"}
  /\ everCapped \in BOOLEAN
  /\ everSuppressedDrop \in BOOLEAN

Init ==
  /\ stream = "ready"
  /\ paused = FALSE
  /\ modelTurn = FALSE
  /\ suppressed = FALSE
  /\ speaking = FALSE
  /\ playbackActive = FALSE
  /\ brainBusy = FALSE
  /\ userTalking = FALSE
  /\ watchdog = "off"
  /\ softRotations = 0
  /\ hardAttempts = 0
  /\ delivery = "none"
  /\ everCapped = FALSE
  /\ everSuppressedDrop = FALSE

\* code: host/src/voice/bridge.ts:845
\* words: Active user speech frames reset and defer the upstream silence countdown so continuous monologues never trigger mid-sentence reconnects, including right after interrupting an active model turn.
SpeechFrame ==
  /\ stream = "ready" /\ ~paused
  /\ userTalking' = TRUE
  /\ watchdog' = IF ~speaking /\ ~playbackActive /\ ~brainBusy THEN "deferring" ELSE watchdog
  /\ UNCHANGED <<stream, paused, modelTurn, suppressed, speaking, playbackActive, brainBusy, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:870
\* words: Once user speech stops, a deferred watchdog enters post-speech silence countdown only while idle and ready.
SpeechStop ==
  /\ userTalking = TRUE
  /\ userTalking' = FALSE
  /\ watchdog' = IF stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive /\ ~brainBusy /\ watchdog = "deferring" THEN "countdown" ELSE "off"
  /\ UNCHANGED <<stream, paused, modelTurn, suppressed, speaking, playbackActive, brainBusy, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:840
\* words: Post-speech silence watchdog performs a soft rotation without burning hard reconnect attempts or crashing into error.
WatchdogFire ==
  /\ stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive /\ ~brainBusy /\ ~userTalking
  /\ watchdog = "countdown" /\ softRotations < MaxSoftRotations
  /\ stream' = "reconnecting"
  /\ modelTurn' = FALSE
  /\ suppressed' = FALSE
  /\ watchdog' = "off"
  /\ softRotations' = softRotations + 1
  /\ UNCHANGED <<paused, speaking, playbackActive, brainBusy, userTalking, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:837
\* words: Once soft rotations reach MaxSoftRotations (for example under intentional proactive silence), the watchdog disarms cleanly without failing the session.
WatchdogCapped ==
  /\ stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive /\ ~brainBusy /\ ~userTalking
  /\ watchdog = "countdown" /\ softRotations = MaxSoftRotations
  /\ watchdog' = "off"
  /\ everCapped' = TRUE
  /\ UNCHANGED <<stream, paused, modelTurn, suppressed, speaking, playbackActive, brainBusy, userTalking, softRotations, hardAttempts, delivery, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1349
\* words: Unsuppressed upstream assistant PCM audio opens/extends the active model turn, resets soft watchdog rotations, clears any watchdog timer, and extends active speaker playback.
AudioChunk ==
  /\ stream = "ready" /\ ~paused /\ ~suppressed
  /\ modelTurn' = TRUE
  /\ speaking' = TRUE
  /\ playbackActive' = TRUE
  /\ watchdog' = "off"
  /\ softRotations' = 0
  /\ UNCHANGED <<stream, paused, suppressed, brainBusy, userTalking, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1353
\* words: Trailing PCM chunks from a suppressed interrupted model turn are dropped without replaying audio, setting speaking/playback, or resetting the speech watchdog or soft rotations.
SuppressedAudioChunk ==
  /\ stream = "ready" /\ ~paused /\ suppressed
  /\ everSuppressedDrop' = TRUE
  /\ UNCHANGED <<stream, paused, modelTurn, suppressed, speaking, playbackActive, brainBusy, userTalking, watchdog, softRotations, hardAttempts, delivery, everCapped>>

\* code: host/src/voice/bridge.ts:973
\* words: User interrupt during an active model turn sends turn cancellation, arms turn-scoped suppression, halts playback, clears the watchdog, and marks user speech active.
UserInterruptActive ==
  /\ stream = "ready" /\ ~paused /\ modelTurn /\ ~suppressed
  /\ suppressed' = TRUE
  /\ speaking' = FALSE
  /\ playbackActive' = FALSE
  /\ userTalking' = TRUE
  /\ watchdog' = "off"
  /\ UNCHANGED <<stream, paused, modelTurn, brainBusy, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:980
\* words: User interrupt while buffered speaker playback drains after the server turn already finished clears local playback without arming turn suppression so the next reply is never clipped.
UserInterruptDraining ==
  /\ stream = "ready" /\ ~paused /\ ~modelTurn /\ playbackActive
  /\ playbackActive' = FALSE
  /\ userTalking' = TRUE
  /\ watchdog' = "off"
  /\ UNCHANGED <<stream, paused, modelTurn, suppressed, speaking, brainBusy, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1408
\* words: Provider-detected interruption of an unsuppressed active turn ends the turn, clears playback and watchdog, and marks user speech active when unpaused.
ProviderInterruptedActive ==
  /\ stream = "ready" /\ modelTurn /\ ~suppressed
  /\ modelTurn' = FALSE
  /\ speaking' = FALSE
  /\ playbackActive' = FALSE
  /\ userTalking' = IF ~paused THEN TRUE ELSE FALSE
  /\ watchdog' = "off"
  /\ softRotations' = 0
  /\ UNCHANGED <<stream, paused, suppressed, brainBusy, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1414
\* words: When the suppressed interrupted model turn ends via provider interrupted or turnComplete, suppression clears cleanly without wiping the user's new speech or blinding the watchdog.
SuppressedTurnEnd ==
  /\ stream = "ready" /\ modelTurn /\ suppressed
  /\ modelTurn' = FALSE
  /\ suppressed' = FALSE
  /\ UNCHANGED <<stream, paused, speaking, playbackActive, brainBusy, userTalking, watchdog, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1433
\* words: Provider turnComplete ends an unsuppressed model turn while speaker playback remains active until buffered 24 kHz PCM finishes draining.
TurnComplete ==
  /\ stream = "ready" /\ modelTurn /\ ~suppressed
  /\ modelTurn' = FALSE
  /\ speaking' = FALSE
  /\ watchdog' = "off"
  /\ softRotations' = 0
  /\ UNCHANGED <<stream, paused, suppressed, playbackActive, brainBusy, userTalking, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:707
\* words: Buffered speaker audio and its acoustic tail finish draining after generation completes.
PlaybackDrain ==
  /\ ~speaking /\ playbackActive = TRUE
  /\ playbackActive' = FALSE
  /\ UNCHANGED <<stream, paused, modelTurn, suppressed, speaking, brainBusy, userTalking, watchdog, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1886
\* words: Starting a voice brain turn via toolCall counts as real upstream activity, clears any prior turn suppression, and disarms the speech watchdog while thinking.
BrainStart ==
  /\ stream = "ready" /\ ~paused /\ ~brainBusy
  /\ brainBusy' = TRUE
  /\ modelTurn' = FALSE
  /\ suppressed' = FALSE
  /\ speaking' = FALSE
  /\ watchdog' = "off"
  /\ softRotations' = 0
  /\ UNCHANGED <<stream, paused, playbackActive, userTalking, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1935
\* words: Completing a voice brain turn queues its reply for quiet delivery.
BrainDone ==
  /\ brainBusy = TRUE
  /\ brainBusy' = FALSE
  /\ delivery' = "queued"
  /\ UNCHANGED <<stream, paused, modelTurn, suppressed, speaking, playbackActive, userTalking, watchdog, softRotations, hardAttempts, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:708
\* words: Proactive brain or agent deliveries flush only when ready, unpaused, quiet, not suppressing an interrupted turn, and after speaker playback has drained.
FlushDelivery ==
  /\ stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive /\ ~suppressed /\ ~userTalking
  /\ delivery = "queued"
  /\ delivery' = "flushed"
  /\ watchdog' = "off"
  /\ UNCHANGED <<stream, paused, modelTurn, suppressed, speaking, playbackActive, brainBusy, userTalking, softRotations, hardAttempts, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1523
\* words: A hard upstream drop within budget schedules a reconnect and clears active turn, suppression, playback, and watchdog state.
HardDisconnectRetry ==
  /\ stream = "ready" /\ hardAttempts < MaxHardAttempts
  /\ stream' = "reconnecting"
  /\ hardAttempts' = hardAttempts + 1
  /\ modelTurn' = FALSE
  /\ suppressed' = FALSE
  /\ speaking' = FALSE
  /\ playbackActive' = FALSE
  /\ watchdog' = "off"
  /\ UNCHANGED <<paused, brainBusy, userTalking, softRotations, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1526
\* words: Exhausting upstream idle closes while deliberately paused parks the session cleanly instead of entering error.
HardDisconnectParkPaused ==
  /\ stream = "ready" /\ paused /\ hardAttempts = MaxHardAttempts
  /\ stream' = "paused"
  /\ modelTurn' = FALSE
  /\ suppressed' = FALSE
  /\ speaking' = FALSE
  /\ playbackActive' = FALSE
  /\ watchdog' = "off"
  /\ UNCHANGED <<paused, brainBusy, userTalking, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1534
\* words: Exhausting hard reconnect attempts while unpaused transitions the session to terminal failure.
HardDisconnectFail ==
  /\ stream = "ready" /\ ~paused /\ hardAttempts = MaxHardAttempts
  /\ stream' = "failed"
  /\ modelTurn' = FALSE
  /\ suppressed' = FALSE
  /\ speaking' = FALSE
  /\ playbackActive' = FALSE
  /\ watchdog' = "off"
  /\ UNCHANGED <<paused, brainBusy, userTalking, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:1298
\* words: Upstream setupComplete restores readiness with clean turn/suppression state without resetting soft watchdog rotation count so the soft cap remains bounded.
SetupComplete ==
  /\ stream = "reconnecting"
  /\ stream' = "ready"
  /\ modelTurn' = FALSE
  /\ suppressed' = FALSE
  /\ watchdog' = "off"
  /\ UNCHANGED <<paused, speaking, playbackActive, brainBusy, userTalking, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:915
\* words: Pausing halts playback, clears suppression, user speech, and watchdog timers, and prevents failure on idle closes.
Pause ==
  /\ ~paused /\ stream \in {"ready", "reconnecting"}
  /\ paused' = TRUE
  /\ suppressed' = FALSE
  /\ speaking' = FALSE
  /\ playbackActive' = FALSE
  /\ userTalking' = FALSE
  /\ watchdog' = "off"
  /\ UNCHANGED <<stream, modelTurn, brainBusy, softRotations, hardAttempts, delivery, everCapped, everSuppressedDrop>>

\* code: host/src/voice/bridge.ts:928
\* words: Unpausing resets the hard reconnect budget and reconnects a parked stream cleanly.
Unpause ==
  /\ paused /\ stream \in {"ready", "reconnecting", "paused"}
  /\ paused' = FALSE
  /\ hardAttempts' = 0
  /\ watchdog' = "off"
  /\ stream' = IF stream = "paused" THEN "reconnecting" ELSE stream
  /\ UNCHANGED <<modelTurn, suppressed, speaking, playbackActive, brainBusy, userTalking, softRotations, delivery, everCapped, everSuppressedDrop>>

Next ==
  \/ SpeechFrame
  \/ SpeechStop
  \/ WatchdogFire
  \/ WatchdogCapped
  \/ AudioChunk
  \/ SuppressedAudioChunk
  \/ UserInterruptActive
  \/ UserInterruptDraining
  \/ ProviderInterruptedActive
  \/ SuppressedTurnEnd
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

\* words: Turn-scoped interrupt suppression is armed only during an active ready unpaused model turn with playback halted, so it can never get stuck suppressing future replies.
SuppressionSafe ==
  /\ suppressed => (modelTurn /\ stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive)
  /\ speaking => (modelTurn /\ ~suppressed)
  /\ modelTurn => (stream = "ready")

\* words: Playback and pause state remain mutually coherent across disconnects, turns, and parking.
PlaybackAndPauseSafe ==
  /\ speaking => (playbackActive /\ stream = "ready" /\ ~paused)
  /\ playbackActive => (stream = "ready" /\ ~paused)
  /\ stream = "paused" => paused
  /\ paused => (~speaking /\ ~playbackActive /\ ~suppressed /\ ~userTalking /\ watchdog = "off")

\* words: Soft watchdog rotations and hard reconnect attempts stay bounded, and terminal failure occurs only when unpaused after exhausting hard retries.
FailureBounds ==
  /\ softRotations <= MaxSoftRotations
  /\ hardAttempts <= MaxHardAttempts
  /\ stream = "failed" => (hardAttempts = MaxHardAttempts /\ ~paused /\ ~modelTurn /\ ~suppressed /\ ~speaking /\ ~playbackActive /\ watchdog = "off")

Inv ==
  /\ TypeOK
  /\ WatchdogSafe
  /\ SuppressionSafe
  /\ PlaybackAndPauseSafe
  /\ FailureBounds

\* The speech watchdog never fires while the user is still speaking, audio is playing, or the voice brain is thinking.
NeverDisconnectMidSpeech ==
  [][WatchdogFire => (~userTalking /\ ~speaking /\ ~playbackActive /\ ~brainBusy)]_vars

\* Soft watchdog rotations never fail the session or consume hard reconnect attempts.
SoftWatchdogNeverFails ==
  [][WatchdogFire => (stream' # "failed" /\ hardAttempts' = hardAttempts)]_vars

\* A paused session never enters terminal failure.
PausedNeverFails ==
  [][paused => stream' # "failed"]_vars

\* Proactive deliveries never flush while assistant playback is draining, an interrupted turn is suppressing, or the user is speaking.
NoDeliveryOverPlayback ==
  [][FlushDelivery => (stream = "ready" /\ ~paused /\ ~speaking /\ ~playbackActive /\ ~suppressed /\ ~userTalking)]_vars

\* Trailing audio chunks from an interrupted turn never replay to the client and never reset the watchdog or soft rotation counter.
SuppressedAudioNeverReplaysOrBlindsWatchdog ==
  [][SuppressedAudioChunk => (~speaking' /\ ~playbackActive' /\ watchdog' = watchdog /\ softRotations' = softRotations)]_vars

LEMMA InitHolds == Init => Inv
  BY ConstantsOK, SMT DEF Init, Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE SpeechFrame
  BY <1>1, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, SpeechFrame
<1>2. CASE SpeechStop
  BY <1>2, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, SpeechStop
<1>3. CASE WatchdogFire
  BY <1>3, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, WatchdogFire
<1>4. CASE WatchdogCapped
  BY <1>4, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, WatchdogCapped
<1>5. CASE AudioChunk
  BY <1>5, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, AudioChunk
<1>6. CASE SuppressedAudioChunk
  BY <1>6, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, SuppressedAudioChunk
<1>7. CASE UserInterruptActive
  BY <1>7, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, UserInterruptActive
<1>8. CASE UserInterruptDraining
  BY <1>8, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, UserInterruptDraining
<1>9. CASE ProviderInterruptedActive
  BY <1>9, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, ProviderInterruptedActive
<1>10. CASE SuppressedTurnEnd
  BY <1>10, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, SuppressedTurnEnd
<1>11. CASE TurnComplete
  BY <1>11, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, TurnComplete
<1>12. CASE PlaybackDrain
  BY <1>12, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, PlaybackDrain
<1>13. CASE BrainStart
  BY <1>13, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, BrainStart
<1>14. CASE BrainDone
  BY <1>14, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, BrainDone
<1>15. CASE FlushDelivery
  BY <1>15, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, FlushDelivery
<1>16. CASE HardDisconnectRetry
  BY <1>16, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, HardDisconnectRetry
<1>17. CASE HardDisconnectParkPaused
  BY <1>17, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, HardDisconnectParkPaused
<1>18. CASE HardDisconnectFail
  BY <1>18, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, HardDisconnectFail
<1>19. CASE SetupComplete
  BY <1>19, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, SetupComplete
<1>20. CASE Pause
  BY <1>20, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, Pause
<1>21. CASE Unpause
  BY <1>21, ConstantsOK, SMT DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, Unpause
<1>22. CASE UNCHANGED vars
  BY <1>22 DEF Inv, TypeOK, WatchdogSafe, SuppressionSafe, PlaybackAndPauseSafe, FailureBounds, vars
<1>23. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19, <1>20, <1>21, <1>22 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec
====
