---- MODULE AgentVoice ----
\* models: ui/src/features/voice/store.ts, host/src/voice/bridge.ts, host/src/voice/agent.ts
\* words: One shortcut binds one chat. A spoken turn can authorize one dispatch, while answers can wait or be read again without granting permission to send.
EXTENDS Naturals, TLAPS
CONSTANTS Agents, None
ASSUME Ids == None \notin Agents

\* selected is the UI's confirmed local chat; target is the socket's immutable binding.
\* One outstanding tool continuation and one representative completed answer are tracked.
\* An invalidated continuation can still return after another call starts. Its old source
\* cannot equal the new utterance, even on the same agent. A send means invoking the
\* host adapter, not a guarantee that an already issued message can be recalled.
\* carried says that the outstanding call has its complete words. From then on it no longer
\* needs the current turn, which the provider can end in the same moment it calls.
VARIABLES selected, target, phase, speech, claim, pending, carried, sends, recipient, reply, passage, event
call == <<selected, target, phase>>
turn == <<speech, claim, sends, recipient>>
work == <<pending, carried>>
answer == <<reply, passage>>
vars == <<call, turn, work, answer, event>>

\* Last transition is a history witness for resets and rejected completions that
\* would otherwise only revisit earlier states. No guard depends on it.
TypeOK ==
  /\ selected \in Agents \cup {None} /\ target \in Agents \cup {None}
  /\ phase \in {"off", "connecting", "live", "paused", "rotating"}
  /\ speech \in {"empty", "partial", "complete"}
  /\ claim \in {"free", "held", "used"}
  /\ pending \in Agents \cup {None} /\ carried \in BOOLEAN
  /\ sends \in 0..1 /\ recipient \in Agents \cup {None}
  /\ reply \in Agents \cup {None}
  /\ passage \in {"absent", "queued", "playing", "next", "done"}
  /\ event \in {"init", "open", "ready", "hear", "claim", "settle", "local", "send", "discard",
                "turn", "reset", "reply", "play", "ack", "replay", "suspend", "leave"}

Quiet == speech = "empty" /\ claim = "free" /\ sends = 0 /\ recipient = None
NoAnswer == reply = None /\ passage = "absent"
ClearTurn == speech' = "empty" /\ claim' = "free" /\ sends' = 0 /\ recipient' = None
Init ==
  /\ selected = None /\ target = None /\ phase = "off"
  /\ Quiet /\ pending = None /\ carried = FALSE /\ NoAnswer /\ event = "init"

\* code: ui/src/features/voice/store.ts:957
\* words: Only a trusted shortcut on an eligible visible composer starts a new binding.
Open ==
  /\ phase = "off"
  /\ selected' \in Agents /\ target' = selected' /\ phase' = "connecting"
  /\ UNCHANGED <<turn, work, answer>> /\ event' = "open"

\* code: ui/src/features/voice/store.ts:669
\* words: Matching ready, or resumption of the same verified call. Mismatch is Leave.
Ready ==
  /\ phase \in {"connecting", "paused", "rotating"}
  /\ phase' = "live" /\ event' = "ready"
  /\ UNCHANGED <<selected, target, turn, work, answer>>

\* code: host/src/voice/agent.ts:237
\* words: Speech may arrive before or after the tool claim. A user talking cuts the reading.
Hear ==
  /\ phase = "live" /\ speech # "complete"
  /\ speech' \in {"partial", "complete"}
  /\ passage' = IF passage \in {"playing", "next"} THEN "done" ELSE passage
  /\ UNCHANGED <<call, claim, work, sends, recipient, reply>> /\ event' = "hear"

\* code: host/src/voice/agent.ts:251
\* words: A send or stop reserves its source synchronously before waiting for words or a run lookup.
Claim ==
  /\ phase = "live" /\ claim = "free" /\ pending = None /\ passage # "playing"
  /\ pending' = target /\ carried' = FALSE /\ claim' = "held" /\ event' = "claim"
  /\ UNCHANGED <<call, speech, sends, recipient, answer>>

\* code: host/src/voice/agent.ts:264
\* words: A status, page or explanation request consumes this utterance without sending it.
Discuss ==
  /\ phase = "live" /\ claim = "free" /\ speech = "complete"
  /\ claim' = "used" /\ event' = "local"
  /\ UNCHANGED <<call, speech, work, sends, recipient, answer>>

\* code: host/src/voice/agent.ts:253
\* words: Once the words are complete the call holds them itself. A turn that ended meanwhile makes room for the next one.
Settle ==
  /\ claim = "held" /\ speech = "complete" /\ ~carried
  /\ carried' = TRUE /\ event' = "settle"
  /\ (UNCHANGED turn \/ ClearTurn)
  /\ UNCHANGED <<call, pending, answer>>

\* code: host/src/voice/agent.ts:289
\* words: Only a continuation that holds its complete words may invoke the adapter, once.
Dispatch ==
  /\ carried /\ phase \in {"live", "rotating"}
  /\ IF claim = "held"
       THEN recipient' = pending /\ sends' = sends + 1 /\ claim' = "used"
       ELSE UNCHANGED <<recipient, sends, claim>>
  /\ pending' = None /\ carried' = FALSE /\ event' = "send"
  /\ UNCHANGED <<call, speech, answer>>

\* code: host/src/voice/agent.ts:257
\* words: A callback for a replaced utterance or a cancelled request returns without acting.
Discard ==
  /\ pending # None
  /\ pending' = None /\ carried' = FALSE /\ claim' = IF claim = "held" THEN "used" ELSE claim
  /\ UNCHANGED <<call, speech, sends, recipient, answer>> /\ event' = "discard"

\* code: host/src/voice/agent.ts:204
\* words: The provider ending its turn never takes the words from a call that still waits for them.
TurnEnds ==
  /\ phase = "live" /\ event' = "turn"
  /\ IF claim = "held" /\ ~carried THEN UNCHANGED turn ELSE ClearTurn
  /\ UNCHANGED <<call, work, answer>>

\* code: host/src/voice/agent.ts:227
\* words: Talking over it drops the current words, also from the call that claimed them, and cuts an unfinished reading.
Interrupt ==
  /\ phase = "live" /\ ClearTurn /\ event' = "reset"
  /\ carried' = (carried /\ claim # "held")
  /\ passage' = IF passage \in {"playing", "next"} THEN "done" ELSE passage
  /\ UNCHANGED <<call, pending, reply>>

\* code: host/src/voice/agent.ts:139
\* words: Only a newer completion for this binding enters the queue. Repeated and unrelated snapshots stutter.
Receive ==
  /\ phase \in {"live", "paused", "rotating"} /\ reply = None
  /\ reply' = target /\ passage' = "queued" /\ event' = "reply"
  /\ UNCHANGED <<call, turn, work>>

\* code: host/src/voice/bridge.ts:733
\* words: Quiet live connection and no active tool are required before readback.
Play ==
  /\ phase = "live" /\ speech = "empty" /\ claim = "free"
  /\ passage \in {"queued", "next"}
  /\ passage' = "playing" /\ event' = "play"
  /\ UNCHANGED <<call, turn, work, reply>>

\* code: host/src/voice/agent.ts:210
\* words: Provider completion commits a passage; a long full read can have another passage.
Acknowledge ==
  /\ passage = "playing"
  /\ passage' \in {"next", "done"} /\ event' = "ack"
  /\ UNCHANGED <<call, turn, work, reply>>

\* code: host/src/voice/agent.ts:163
Replay ==
  /\ phase = "live" /\ passage = "done"
  /\ passage' = "queued" /\ event' = "replay"
  /\ UNCHANGED <<call, turn, work, reply>>

\* code: host/src/voice/agent.ts:222
\* words: Pause and provider rotation invalidate speech but keep the current answer and uncommitted passage.
Suspend ==
  /\ phase = "live" /\ phase' \in {"paused", "rotating"} /\ ClearTurn
  /\ carried' = (carried /\ claim # "held" /\ phase' = "rotating")
  /\ passage' = IF passage = "playing" THEN "queued" ELSE passage
  /\ UNCHANGED <<selected, target, pending, reply>> /\ event' = "suspend"

\* code: ui/src/features/voice/store.ts:1004
\* words: Shortcut, navigation, host change, failed handshake or close ends authority without switching the recipient.
Leave ==
  /\ phase # "off" /\ phase' = "off" /\ selected' = None /\ target' = None
  /\ ClearTurn /\ reply' = None /\ passage' = "absent" /\ UNCHANGED pending /\ carried' = FALSE /\ event' = "leave"

Next ==
  \/ Open \/ Ready \/ Hear \/ Claim \/ Discuss \/ Settle \/ Dispatch \/ Discard
  \/ TurnEnds \/ Interrupt \/ Receive \/ Play \/ Acknowledge \/ Replay \/ Suspend \/ Leave
Spec == Init /\ [][Next]_vars

\* words: There is one owner; outside the verified call there is no speech to act on.
Bound ==
  /\ selected = target /\ (phase = "off" <=> target = None)
  /\ (phase # "live" => Quiet)
  /\ (phase \in {"off", "connecting"} => NoAnswer)

\* words: One complete utterance can be used at most once and only for its own agent.
OneDispatch ==
  /\ (claim = "held" => pending = selected /\ pending # None)
  /\ (carried => pending = selected /\ pending # None /\ phase \in {"live", "rotating"})
  /\ (carried /\ claim = "held" => speech = "complete")
  /\ (sends = 0 <=> recipient = None)
  /\ (sends # 0 => claim = "used" /\ speech = "complete" /\ recipient = selected /\ sends = 1)
  /\ (event = "send" => pending = None /\ ~carried /\ phase \in {"live", "rotating"})

\* words: A voice reply belongs to the pinned agent and cannot speak while paused or carry a pending command.
ReadOnly ==
  /\ (passage = "absent" <=> reply = None)
  /\ (reply # None => reply = selected)
  /\ (passage = "playing" => phase = "live" /\ Quiet)
  /\ (event = "local" => sends = 0)

Inv == TypeOK /\ Bound /\ OneDispatch /\ ReadOnly

LEMMA Initially == Init => Inv
  BY Ids, SMT DEF Init, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly

LEMMA Inductive == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Open
  BY <1>1, Ids, SMTT(30) DEF Open, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>2. CASE Ready
  BY <1>2, Ids, SMTT(30) DEF Ready, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>3. CASE Hear
  BY <1>3, Ids, SMTT(30) DEF Hear, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>4. CASE Claim
  BY <1>4, Ids, SMTT(30) DEF Claim, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>5. CASE Discuss
  BY <1>5, Ids, SMTT(30) DEF Discuss, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>6. CASE Settle
  BY <1>6, Ids, SMTT(30) DEF Settle, call, turn, work, answer, ClearTurn, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>7. CASE Dispatch
  BY <1>7, Ids, SMTT(30) DEF Dispatch, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>8. CASE Discard
  BY <1>8, Ids, SMTT(30) DEF Discard, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>9. CASE TurnEnds
  BY <1>9, Ids, SMTT(30) DEF TurnEnds, call, turn, work, answer, ClearTurn, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>10. CASE Interrupt
  BY <1>10, Ids, SMTT(30) DEF Interrupt, call, turn, work, answer, ClearTurn, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>11. CASE Receive
  BY <1>11, Ids, SMTT(30) DEF Receive, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>12. CASE Play
  BY <1>12, Ids, SMTT(30) DEF Play, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>13. CASE Acknowledge
  BY <1>13, Ids, SMTT(30) DEF Acknowledge, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>14. CASE Replay
  BY <1>14, Ids, SMTT(30) DEF Replay, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>15. CASE Suspend
  BY <1>15, Ids, SMTT(30) DEF Suspend, call, turn, work, answer, ClearTurn, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>16. CASE Leave
  BY <1>16, Ids, SMTT(30) DEF Leave, call, turn, work, answer, ClearTurn, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>17. CASE UNCHANGED vars
  BY <1>17, Ids, SMTT(30) DEF vars, call, turn, work, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>18. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17 DEF Next

THEOREM AlwaysIsolated == Spec => []Inv
  BY Initially, Inductive, PTL DEF Spec
====
