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
VARIABLES selected, target, phase, speech, claim, pending, sends, recipient, reply, passage, event
call == <<selected, target, phase>>
turn == <<speech, claim, sends, recipient>>
answer == <<reply, passage>>
vars == <<call, turn, pending, answer, event>>

\* Last transition is a history witness for resets and rejected completions that
\* would otherwise only revisit earlier states. No guard depends on it.
TypeOK ==
  /\ selected \in Agents \cup {None} /\ target \in Agents \cup {None}
  /\ phase \in {"off", "connecting", "live", "paused", "rotating"}
  /\ speech \in {"empty", "partial", "complete"}
  /\ claim \in {"free", "held", "used"}
  /\ pending \in Agents \cup {None}
  /\ sends \in 0..1 /\ recipient \in Agents \cup {None}
  /\ reply \in Agents \cup {None}
  /\ passage \in {"absent", "queued", "playing", "next", "done"}
  /\ event \in {"init", "open", "ready", "hear", "claim", "local", "send", "discard",
                "reset", "reply", "play", "ack", "replay", "suspend", "leave"}

Quiet == speech = "empty" /\ claim = "free" /\ sends = 0 /\ recipient = None
NoAnswer == reply = None /\ passage = "absent"
ClearTurn == speech' = "empty" /\ claim' = "free" /\ sends' = 0 /\ recipient' = None
Init ==
  /\ selected = None /\ target = None /\ phase = "off"
  /\ Quiet /\ pending = None /\ NoAnswer /\ event = "init"

\* code: ui/src/features/voice/store.ts:931
\* words: Only a trusted shortcut on an eligible visible composer starts a new binding.
Open ==
  /\ phase = "off"
  /\ selected' \in Agents /\ target' = selected' /\ phase' = "connecting"
  /\ UNCHANGED <<turn, pending, answer>> /\ event' = "open"

\* code: ui/src/features/voice/store.ts:644
\* words: Matching ready, or resumption of the same verified call. Mismatch is Leave.
Ready ==
  /\ phase \in {"connecting", "paused", "rotating"}
  /\ phase' = "live" /\ event' = "ready"
  /\ UNCHANGED <<selected, target, turn, pending, answer>>

\* code: host/src/voice/agent.ts:228
\* words: Speech may arrive before or after the tool claim. A user talking cuts the reading.
Hear ==
  /\ phase = "live" /\ speech # "complete"
  /\ speech' \in {"partial", "complete"}
  /\ passage' = IF passage \in {"playing", "next"} THEN "done" ELSE passage
  /\ UNCHANGED <<call, claim, pending, sends, recipient, reply>> /\ event' = "hear"

\* code: host/src/voice/agent.ts:242
\* words: A send or stop reserves its source synchronously before waiting for words or a run lookup.
Claim ==
  /\ phase = "live" /\ claim = "free" /\ pending = None /\ passage # "playing"
  /\ pending' = target /\ claim' = "held" /\ event' = "claim"
  /\ UNCHANGED <<call, speech, sends, recipient, answer>>

\* code: host/src/voice/agent.ts:252
\* words: A status, page or explanation request consumes this utterance without sending it.
Discuss ==
  /\ phase = "live" /\ claim = "free" /\ speech = "complete"
  /\ claim' = "used" /\ event' = "local"
  /\ UNCHANGED <<call, speech, pending, sends, recipient, answer>>

\* code: host/src/voice/agent.ts:246
\* words: Only the continuation still holding this utterance may invoke the adapter.
Dispatch ==
  /\ claim = "held" /\ speech = "complete"
  /\ recipient' = pending /\ sends' = sends + 1
  /\ pending' = None /\ claim' = "used" /\ event' = "send"
  /\ UNCHANGED <<call, speech, answer>>

\* code: host/src/voice/agent.ts:245
\* words: A callback for a replaced utterance or a cancelled request returns without acting.
Discard ==
  /\ pending # None
  /\ pending' = None /\ claim' = IF claim = "held" THEN "used" ELSE claim
  /\ UNCHANGED <<call, speech, sends, recipient, answer>> /\ event' = "discard"

\* code: host/src/voice/agent.ts:207
\* words: User turn completion or deliberate interruption replaces the source; an unfinished reading is cut on interruption.
Reset ==
  /\ phase = "live" /\ ClearTurn /\ event' = "reset"
  /\ passage' = IF passage \in {"playing", "next"} THEN "done" ELSE passage
  /\ UNCHANGED <<call, pending, reply>>

\* code: host/src/voice/agent.ts:130
\* words: Only a newer completion for this binding enters the queue. Repeated and unrelated snapshots stutter.
Receive ==
  /\ phase \in {"live", "paused", "rotating"} /\ reply = None
  /\ reply' = target /\ passage' = "queued" /\ event' = "reply"
  /\ UNCHANGED <<call, turn, pending>>

\* code: host/src/voice/bridge.ts:733
\* words: Quiet live connection and no active tool are required before readback.
Play ==
  /\ phase = "live" /\ speech = "empty" /\ claim = "free"
  /\ passage \in {"queued", "next"}
  /\ passage' = "playing" /\ event' = "play"
  /\ UNCHANGED <<call, turn, pending, reply>>

\* code: host/src/voice/agent.ts:198
\* words: Provider completion commits a passage; a long full read can have another passage.
Acknowledge ==
  /\ passage = "playing"
  /\ passage' \in {"next", "done"} /\ event' = "ack"
  /\ UNCHANGED <<call, turn, pending, reply>>

\* code: host/src/voice/agent.ts:157
Replay ==
  /\ phase = "live" /\ passage = "done"
  /\ passage' = "queued" /\ event' = "replay"
  /\ UNCHANGED <<call, turn, pending, reply>>

\* code: host/src/voice/agent.ts:213
\* words: Pause and provider rotation invalidate speech but keep the current answer and uncommitted passage.
Suspend ==
  /\ phase = "live" /\ phase' \in {"paused", "rotating"} /\ ClearTurn
  /\ passage' = IF passage = "playing" THEN "queued" ELSE passage
  /\ UNCHANGED <<selected, target, pending, reply>> /\ event' = "suspend"

\* code: ui/src/features/voice/store.ts:458
\* words: Shortcut, navigation, host change, failed handshake or close ends authority without switching the recipient.
Leave ==
  /\ phase # "off" /\ phase' = "off" /\ selected' = None /\ target' = None
  /\ ClearTurn /\ reply' = None /\ passage' = "absent" /\ UNCHANGED pending /\ event' = "leave"

Next ==
  \/ Open \/ Ready \/ Hear \/ Claim \/ Discuss \/ Dispatch \/ Discard
  \/ Reset \/ Receive \/ Play \/ Acknowledge \/ Replay \/ Suspend \/ Leave
Spec == Init /\ [][Next]_vars

\* words: There is one owner; outside the verified call there is no speech to act on.
Bound ==
  /\ selected = target /\ (phase = "off" <=> target = None)
  /\ (phase # "live" => Quiet)
  /\ (phase \in {"off", "connecting"} => NoAnswer)

\* words: One complete utterance can be used at most once and only for its own agent.
OneDispatch ==
  /\ (claim = "held" => pending = selected /\ pending # None)
  /\ (sends = 0 <=> recipient = None)
  /\ (sends # 0 => claim = "used" /\ speech = "complete" /\ recipient = selected /\ sends = 1)
  /\ (event = "send" => sends = 1 /\ phase = "live")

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
  BY <1>1, Ids, SMT DEF Open, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>2. CASE Ready
  BY <1>2, Ids, SMT DEF Ready, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>3. CASE Hear
  BY <1>3, Ids, SMT DEF Hear, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>4. CASE Claim
  BY <1>4, Ids, SMT DEF Claim, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>5. CASE Discuss
  BY <1>5, Ids, SMT DEF Discuss, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>6. CASE Dispatch
  BY <1>6, Ids, SMT DEF Dispatch, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>7. CASE Discard
  BY <1>7, Ids, SMT DEF Discard, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>8. CASE Reset
  BY <1>8, Ids, SMT DEF Reset, call, turn, answer, ClearTurn, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>9. CASE Receive
  BY <1>9, Ids, SMT DEF Receive, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>10. CASE Play
  BY <1>10, Ids, SMT DEF Play, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>11. CASE Acknowledge
  BY <1>11, Ids, SMT DEF Acknowledge, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>12. CASE Replay
  BY <1>12, Ids, SMT DEF Replay, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>13. CASE Suspend
  BY <1>13, Ids, SMT DEF Suspend, call, turn, answer, ClearTurn, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>14. CASE Leave
  BY <1>14, Ids, SMT DEF Leave, call, turn, answer, ClearTurn, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>15. CASE UNCHANGED vars
  BY <1>15, Ids, SMT DEF vars, call, turn, answer, Quiet, NoAnswer, Inv, TypeOK, Bound, OneDispatch, ReadOnly
<1>16. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15 DEF Next

THEOREM AlwaysIsolated == Spec => []Inv
  BY Initially, Inductive, PTL DEF Spec
====
