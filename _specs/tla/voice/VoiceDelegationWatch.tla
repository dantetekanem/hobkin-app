---- MODULE VoiceDelegationWatch ----
\* models: host/src/voice/bridge.ts, host/src/voice/companion.ts
\* words: Voice delegates a main-chat turn, watches its new reply and fences asynchronous settlement on voice-session restart, not upstream rotation.
EXTENDS Naturals, TLAPS
CONSTANTS Requests, MaxGeneration
ASSUME ConstantsOK == MaxGeneration \in Nat

\* Each slot describes one fresh tool-call identity with a distinct normalized fingerprint.
\* A duplicate attempt at that fingerprint does not reserve another slot. The main
\* run is represented separately from the voice watch; dropping a watch leaves it alone.
\* One admitted call per slot bounds the history, not the real number of calls.
VARIABLES phase, chat, gen, owner, closed, evidence
vars == <<phase, chat, gen, owner, closed, evidence>>
Active == {"sending", "watching", "reading"}
Finished == {"reply", "stopped", "failed", "cancelled"}
\* One last-observation witness makes map-preserving callbacks visible to TLC.
Flags == {"none", "duplicate", "reconnected", "barge", "baseline", "stale", "retried", "readreply"}
TypeOK ==
  /\ phase \in [Requests -> {"unused", "fenced"} \cup Active \cup Finished]
  /\ chat \in [Requests -> {"none", "running", "reply", "followup", "stopped", "failed", "empty"}]
  /\ gen \in Nat
  /\ owner \in [Requests -> Nat]
  /\ closed \in BOOLEAN
  /\ evidence \in Flags
Init ==
  /\ phase = [r \in Requests |-> "unused"]
  /\ chat = [r \in Requests |-> "none"]
  /\ gen = 0
  /\ owner = [r \in Requests |-> 0]
  /\ closed = FALSE
  /\ evidence = "none"

\* code: host/src/voice/bridge.ts:1850
\* words: Reserve fingerprint, capture the baseline and begin delegation before awaiting the main-chat send.
Send(r) ==
  /\ ~closed /\ phase[r] = "unused"
  /\ phase' = [phase EXCEPT ![r] = "sending"]
  /\ owner' = [owner EXCEPT ![r] = gen]
  /\ UNCHANGED <<chat, gen, closed, evidence>>

\* code: host/src/voice/bridge.ts:1836
\* words: A second call with an active fingerprint returns already_running and never submits another main turn.
Duplicate(r) ==
  /\ phase[r] \in Active
  /\ evidence' = "duplicate"
  /\ UNCHANGED <<phase, chat, gen, owner, closed>>

\* code: host/src/voice/bridge.ts:1889
\* words: The main chat can accept the send before the voice promise resolves (even if voice subsequently releases its reservation).
MainAccept(r) ==
  /\ phase[r] \in {"sending", "fenced", "cancelled"} /\ chat[r] = "none"
  /\ chat' = [chat EXCEPT ![r] = "running"]
  /\ UNCHANGED <<phase, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1917
\* words: Only a current send can install its watch after the main-chat acknowledgement.
Watch(r) ==
  /\ phase[r] = "sending" /\ chat[r] # "none"
  /\ ~closed /\ owner[r] = gen
  /\ phase' = [phase EXCEPT ![r] = "watching"]
  /\ UNCHANGED <<chat, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1922
SendError(r) ==
  /\ phase[r] = "sending" /\ chat[r] = "none"
  /\ phase' = [phase EXCEPT ![r] = "failed"]
  /\ UNCHANGED <<chat, gen, owner, closed, evidence>>

\* code: host/src/voice/companion.ts:141
\* words: A baseline-only snapshot supplies no matched new-turn reply and cannot settle a watch.
BaselineOnly(r) ==
  /\ phase[r] = "watching" /\ chat[r] = "running"
  /\ evidence' = "baseline"
  /\ UNCHANGED <<phase, chat, gen, owner, closed>>

\* Main-chat events remain enabled even after voice cancellation or restart.
\* The reply event abstracts an eligible new matching user/assistant pair or
\* run-scoped reply details, not the entire transcript or its retention policy.
\* code: host/src/voice/bridge.ts:1725
MainReply(r) ==
  /\ chat[r] = "running"
  /\ chat' = [chat EXCEPT ![r] = "reply"]
  /\ UNCHANGED <<phase, gen, owner, closed, evidence>>

\* code: host/src/voice/companion.ts:148
MainFollowup(r) ==
  /\ chat[r] = "reply"
  /\ chat' = [chat EXCEPT ![r] = "followup"]
  /\ UNCHANGED <<phase, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1758
MainStop(r) ==
  /\ chat[r] = "running"
  /\ chat' = [chat EXCEPT ![r] = "stopped"]
  /\ UNCHANGED <<phase, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1764
MainFail(r) ==
  /\ chat[r] = "running"
  /\ chat' = [chat EXCEPT ![r] = "failed"]
  /\ UNCHANGED <<phase, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1791
MainEmpty(r) ==
  /\ chat[r] = "running"
  /\ chat' = [chat EXCEPT ![r] = "empty"]
  /\ UNCHANGED <<phase, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1726
\* words: A reply followed by another user turn settles even before terminal run state is observed.
Followup(r) ==
  /\ phase[r] = "watching" /\ chat[r] = "followup"
  /\ phase' = [phase EXCEPT ![r] = "reply"]
  /\ UNCHANGED <<chat, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1736
Reply(r) ==
  /\ phase[r] = "watching" /\ chat[r] = "reply"
  /\ phase' = [phase EXCEPT ![r] = "reply"]
  /\ UNCHANGED <<chat, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1731
\* words: Terminal resolution reserves settlement across an asynchronous read; Cancel ignores an already-settling watch.
BeginRead(r) ==
  /\ phase[r] = "watching" /\ chat[r] \in {"running", "stopped", "failed", "empty", "reply"}
  /\ phase' = [phase EXCEPT ![r] = "reading"]
  /\ UNCHANGED <<chat, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1805
\* words: A missing-run inspection reporting running/waiting releases settlement and resumes observation.
RetryRead(r) ==
  /\ phase[r] = "reading" /\ chat[r] = "running"
  /\ phase' = [phase EXCEPT ![r] = "watching"]
  /\ evidence' = "retried"
  /\ UNCHANGED <<chat, gen, owner, closed>>

\* code: host/src/voice/bridge.ts:1785
\* words: The nonqueued run-scoped fallback can yield a reply without a transcript match.
ReadReply(r) ==
  /\ phase[r] = "reading" /\ chat[r] \in {"reply", "followup"}
  /\ phase' = [phase EXCEPT ![r] = "reply"]
  /\ evidence' = "readreply"
  /\ UNCHANGED <<chat, gen, owner, closed>>

\* code: host/src/voice/bridge.ts:1790
ReadEmpty(r) ==
  /\ phase[r] = "reading" /\ chat[r] = "empty"
  /\ phase' = [phase EXCEPT ![r] = "failed"]
  /\ UNCHANGED <<chat, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1761
Stopped(r) ==
  /\ phase[r] = "reading" /\ chat[r] = "stopped"
  /\ ~closed /\ owner[r] = gen
  /\ phase' = [phase EXCEPT ![r] = "stopped"]
  /\ UNCHANGED <<chat, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1767
Failed(r) ==
  /\ phase[r] = "reading" /\ chat[r] = "failed"
  /\ ~closed /\ owner[r] = gen
  /\ phase' = [phase EXCEPT ![r] = "failed"]
  /\ UNCHANGED <<chat, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1073
\* words: The user's Cancel releases a sending or non-settling watch, not the main-chat run.
UserCancel(r) ==
  /\ phase[r] \in {"sending", "watching"}
  /\ phase' = [phase EXCEPT ![r] = "cancelled"]
  /\ UNCHANGED <<chat, gen, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:1082
\* words: Talking over hobkin, and the provider dropping its open calls because of it, leaves the request and its watch alone.
BargeIn(r) ==
  /\ phase[r] \in Active
  /\ evidence' = "barge"
  /\ UNCHANGED <<phase, chat, gen, owner, closed>>

\* code: host/src/voice/bridge.ts:1614
Reconnect(r) ==
  /\ phase[r] \in Active
  /\ evidence' = "reconnected"
  /\ UNCHANGED <<phase, chat, gen, owner, closed>>

\* code: host/src/voice/bridge.ts:1165
Restart ==
  /\ ~closed
  /\ gen' = gen + 1
  /\ phase' = [r \in Requests |-> IF phase[r] \in Active THEN "fenced" ELSE phase[r]]
  /\ UNCHANGED <<chat, owner, closed, evidence>>

\* code: host/src/voice/bridge.ts:2368
CloseSession ==
  /\ ~closed
  /\ closed' = TRUE
  /\ gen' = gen + 1
  /\ phase' = [r \in Requests |-> IF phase[r] \in Active THEN "fenced" ELSE phase[r]]
  /\ UNCHANGED <<chat, owner, evidence>>

\* code: host/src/voice/bridge.ts:1670
StaleCallback(r) ==
  /\ phase[r] = "fenced" /\ owner[r] < gen
  /\ evidence' = "stale"
  /\ UNCHANGED <<phase, chat, gen, owner, closed>>

Next ==
  \/ \E r \in Requests : Send(r) \/ Duplicate(r) \/ MainAccept(r) \/ Watch(r) \/ SendError(r)
  \/ \E r \in Requests : BaselineOnly(r) \/ MainReply(r) \/ MainFollowup(r) \/ MainStop(r) \/ MainFail(r) \/ MainEmpty(r)
  \/ \E r \in Requests : Followup(r) \/ Reply(r) \/ BeginRead(r) \/ RetryRead(r) \/ ReadReply(r) \/ ReadEmpty(r) \/ Stopped(r) \/ Failed(r)
  \/ \E r \in Requests : UserCancel(r) \/ BargeIn(r) \/ Reconnect(r) \/ StaleCallback(r)
  \/ Restart \/ CloseSession
Spec == Init /\ [][Next]_vars

\* Dropping a reservation never aborts the delegated run itself.
NoMainCancellation == [][\A r \in Requests :
  (phase[r] \in Active /\ phase'[r] \in {"fenced", "cancelled"}) => chat'[r] = chat[r]]_vars

\* Generation is unbounded in the implementation; TLC explores one voice-session cutoff.
SmallGeneration == gen <= MaxGeneration
\* words: A watch or send is owned by the current open session; invalidated identities cannot become active again.
CurrentOwner == \A r \in Requests :
  /\ (phase[r] \in Active => ~closed /\ owner[r] = gen)
  /\ (phase[r] = "fenced" => owner[r] < gen)
  /\ owner[r] <= gen
\* words: An installed watch has an accepted main turn; a pending read still identifies an accepted run.
AcceptedWatch == \A r \in Requests :
  /\ (phase[r] = "watching" => chat[r] # "none")
  /\ (phase[r] = "reading" => chat[r] # "none")
\* words: Success requires new-turn reply evidence; an older baseline-only answer is never that evidence.
ReplyIsolation == \A r \in Requests : phase[r] = "reply" => chat[r] \in {"reply", "followup"}
\* words: A stopped settlement has main-chat interruption evidence, distinct from the user's Cancel.
StoppedEvidence == \A r \in Requests : phase[r] = "stopped" => chat[r] = "stopped"
Inv == TypeOK /\ CurrentOwner /\ AcceptedWatch /\ ReplyIsolation /\ StoppedEvidence

\* A terminal phase is immutable for its unique tool-call identity, including after a restart.
AtMostOnce == [][\A r \in Requests : phase[r] \in Finished \cup {"fenced"} => phase'[r] = phase[r]]_vars

LEMMA InitHolds == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Flags

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. ASSUME NEW r \in Requests, Send(r) PROVE Inv'
  BY <1>1, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, Send
<1>2. ASSUME NEW r \in Requests, Duplicate(r) PROVE Inv'
  BY <1>2, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, Duplicate
<1>3. ASSUME NEW r \in Requests, MainAccept(r) PROVE Inv'
  BY <1>3, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, MainAccept
<1>4. ASSUME NEW r \in Requests, Watch(r) PROVE Inv'
  BY <1>4, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, Watch
<1>5. ASSUME NEW r \in Requests, SendError(r) PROVE Inv'
  BY <1>5, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, SendError
<1>6. ASSUME NEW r \in Requests, BaselineOnly(r) PROVE Inv'
  BY <1>6, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, BaselineOnly
<1>7. ASSUME NEW r \in Requests, MainReply(r) PROVE Inv'
  BY <1>7, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, MainReply
<1>8. ASSUME NEW r \in Requests, MainFollowup(r) PROVE Inv'
  BY <1>8, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, MainFollowup
<1>9. ASSUME NEW r \in Requests, MainStop(r) PROVE Inv'
  BY <1>9, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, MainStop
<1>10. ASSUME NEW r \in Requests, MainFail(r) PROVE Inv'
  BY <1>10, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, MainFail
<1>11. ASSUME NEW r \in Requests, MainEmpty(r) PROVE Inv'
  BY <1>11, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, MainEmpty
<1>12. ASSUME NEW r \in Requests, Followup(r) PROVE Inv'
  BY <1>12, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, Followup
<1>13. ASSUME NEW r \in Requests, Reply(r) PROVE Inv'
  BY <1>13, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, Reply
<1>14. ASSUME NEW r \in Requests, BeginRead(r) PROVE Inv'
  BY <1>14, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, BeginRead
<1>15. ASSUME NEW r \in Requests, RetryRead(r) PROVE Inv'
  BY <1>15, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, RetryRead
<1>16. ASSUME NEW r \in Requests, ReadReply(r) PROVE Inv'
  BY <1>16, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, ReadReply
<1>17. ASSUME NEW r \in Requests, ReadEmpty(r) PROVE Inv'
  BY <1>17, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, ReadEmpty
<1>18. ASSUME NEW r \in Requests, Stopped(r) PROVE Inv'
  BY <1>18, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, Stopped
<1>19. ASSUME NEW r \in Requests, Failed(r) PROVE Inv'
  BY <1>19, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, Failed
<1>20. ASSUME NEW r \in Requests, UserCancel(r) PROVE Inv'
  BY <1>20, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, UserCancel
<1>21. ASSUME NEW r \in Requests, BargeIn(r) PROVE Inv'
  BY <1>21, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, BargeIn
<1>22. ASSUME NEW r \in Requests, Reconnect(r) PROVE Inv'
  BY <1>22, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, Reconnect
<1>23. ASSUME NEW r \in Requests, StaleCallback(r) PROVE Inv'
  BY <1>23, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, StaleCallback
<1>24. CASE Restart
  BY <1>24, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, Restart
<1>25. CASE CloseSession
  BY <1>25, SMT DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, Active, Finished, Flags, CloseSession
<1>26. CASE UNCHANGED vars
  BY <1>26 DEF Inv, TypeOK, CurrentOwner, AcceptedWatch, ReplyIsolation, StoppedEvidence, vars
<1>27. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19, <1>20, <1>21, <1>22, <1>23, <1>24, <1>25, <1>26 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec
====
