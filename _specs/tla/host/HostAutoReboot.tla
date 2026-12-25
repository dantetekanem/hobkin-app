---- MODULE HostAutoReboot ----
\* models: host/src/code-age.ts, host/src/host.ts, host/src/integration-host.ts
\* words: Model one host's auto reboot timer. Split the synchronous callback at its guards to test changed observations and cancellation conservatively. Jitter and the one-minute threshold are tested in TypeScript; the disk observation abstracts that threshold.
EXTENDS TLAPS

VARIABLES kept, phase, first, disk, decision, history
vars == <<kept, phase, first, disk, decision, history>>
Activity == [host : {"quiet", "busy", "unknown"}, parts : {"clear", "blocked", "unknown"}]
NoRead == [host |-> "none", parts |-> "none"]
\* code: host/src/code-age.ts:141
\* words: Snapshot work and the running parts' pause blockers are separate observations. Either can fail.
Quiet(read) == read.host = "quiet" /\ read.parts = "clear"
DiskResult == {"empty", "recent", "settled", "error"}
Live == {"pending", "scanning", "candidate"}
Markers == {"skip", "retry", "veto", "held", "late"}

\* words: Only a kept host starts with a pending check; the others have no timer.
Init == /\ kept \in BOOLEAN
        /\ phase = IF kept THEN "pending" ELSE "stopped"
        /\ first = NoRead /\ disk = "none"
        /\ decision = [last |-> NoRead, retired |-> FALSE] /\ history = {}
TypeOK == /\ kept \in BOOLEAN /\ phase \in Live \cup {"stopped", "restarted"}
          /\ first \in Activity \cup {NoRead} /\ disk \in DiskResult \cup {"none"}
          /\ decision \in [last : Activity \cup {NoRead}, retired : BOOLEAN] /\ history \subseteq Markers

\* code: host/src/code-age.ts:149
\* words: A busy or unreadable host makes no code scan and schedules one later check.
Skip(firstRead) == /\ phase = "pending" /\ ~Quiet(firstRead) /\ history' = history \cup {"skip"}
                   /\ UNCHANGED <<kept, phase, first, disk, decision>>
\* code: host/src/code-age.ts:152
\* words: The timer is consumed, and only a quiet observation admits a scan.
Scan(firstRead) == /\ phase = "pending" /\ Quiet(firstRead)
                   /\ phase' = "scanning" /\ first' = firstRead /\ disk' = "none"
                   /\ UNCHANGED <<kept, decision, history>>
\* code: host/src/code-age.ts:157
\* words: No changed code, changing code, or a failed scan cannot authorize a restart. Re-arm one timer.
Retry(observed) == /\ phase = "scanning" /\ observed # "settled"
                   /\ phase' = "pending" /\ disk' = observed /\ history' = history \cup {"retry"}
                   /\ UNCHANGED <<kept, first, decision>>
\* code: host/src/code-age.ts:157
\* words: A settled newer file is only a candidate; the final guards still have to pass.
Candidate(observed) == /\ phase = "scanning" /\ observed = "settled"
                        /\ phase' = "candidate" /\ disk' = observed
                        /\ UNCHANGED <<kept, first, decision, history>>
\* code: host/src/code-age.ts:157
\* words: If the last activity check fails, re-arm without attempting to retire speech or signal.
Veto(finalRead) == /\ phase = "candidate" /\ ~Quiet(finalRead)
                   /\ phase' = "pending" /\ history' = history \cup {"veto"}
                   /\ UNCHANGED <<kept, first, disk, decision>>
\* code: host/src/code-age.ts:157
\* words: Active speech or a previously retired speech hold prevents signalling even when the host otherwise looks quiet.
Held(finalRead, retired) == /\ phase = "candidate" /\ Quiet(finalRead) /\ ~retired
                            /\ phase' = "pending" /\ history' = history \cup {"held"}
                            /\ UNCHANGED <<kept, first, disk, decision>>
\* code: host/src/code-age.ts:159
\* words: Only fresh quiet and successful speech retirement allow the settled candidate to stop the job and signal once.
Restart(finalRead, retired) == /\ phase = "candidate" /\ Quiet(finalRead) /\ retired
                               /\ phase' = "restarted" /\ decision' = [last |-> finalRead, retired |-> retired]
                               /\ UNCHANGED <<kept, first, disk, history>>
\* code: host/src/host.ts:3296
\* words: Closing stops the job before awaiting any shutdown work; cancellation cannot cause a restart.
Close == /\ phase \in Live /\ phase' = "stopped" /\ UNCHANGED <<kept, first, disk, decision, history>>
\* code: host/src/code-age.ts:139
\* words: A late callback after close does nothing. The marker makes this otherwise stuttering step visible to coverage.
Late == /\ phase = "stopped" /\ kept /\ history' = history \cup {"late"}
        /\ UNCHANGED <<kept, phase, first, disk, decision>>

Next == \/ \E firstRead \in Activity : Skip(firstRead) \/ Scan(firstRead)
        \/ \E observed \in DiskResult : Retry(observed) \/ Candidate(observed)
        \/ \E finalRead \in Activity : Veto(finalRead)
        \/ \E finalRead \in Activity, retired \in BOOLEAN : Held(finalRead, retired) \/ Restart(finalRead, retired)
        \/ Close \/ Late
Spec == Init /\ [][Next]_vars

\* words: Unkept hosts never have a timer or a live callback and never reach a restart.
OnlyKept == (phase \in Live \cup {"restarted"}) => kept
\* words: Every in-progress scan, candidate and restart began with a quiet observation.
ScansQuiet == (phase \in {"scanning", "candidate", "restarted"}) => first.host = "quiet"
\* words: A candidate and any eventual restart come from settled newer code.
SettledOnly == (phase \in {"candidate", "restarted"}) => disk = "settled"
\* words: A restart requires a final quiet check and successful speech retirement, and no other path records such permission.
RestartAuthorized == (phase = "restarted") <=> (decision.last.host = "quiet" /\ decision.retired)
\* words: A blocked or unreadable integration forbids a scan, and a fresh clearance is required to signal.
IntegrationsClear == /\ (phase \in {"scanning", "candidate", "restarted"}) => first.parts = "clear"
                     /\ (phase = "restarted") => decision.last.parts = "clear"
Safe == OnlyKept /\ ScansQuiet /\ SettledOnly /\ RestartAuthorized /\ IntegrationsClear

THEOREM InitSafe == Init => Safe
BY DEF Init, NoRead, Safe, OnlyKept, ScansQuiet, SettledOnly, RestartAuthorized, IntegrationsClear, Live

THEOREM StepSafe == Safe /\ [Next]_vars => Safe'
<1>1. ASSUME Safe, [Next]_vars PROVE Safe'
  <2>1. ASSUME NEW firstRead \in Activity, Skip(firstRead) \/ Scan(firstRead) PROVE Safe'
  BY <1>1, <2>1 DEF Skip, Scan, Quiet, Safe, OnlyKept, ScansQuiet, SettledOnly, RestartAuthorized, IntegrationsClear, Live
  <2>2. ASSUME NEW observed \in DiskResult, Retry(observed) \/ Candidate(observed) PROVE Safe'
  BY <1>1, <2>2 DEF Retry, Candidate, Safe, OnlyKept, ScansQuiet, SettledOnly, RestartAuthorized, IntegrationsClear, Live
  <2>3. ASSUME NEW finalRead \in Activity, Veto(finalRead) PROVE Safe'
  BY <1>1, <2>3 DEF Veto, Safe, OnlyKept, ScansQuiet, SettledOnly, RestartAuthorized, IntegrationsClear, Live
  <2>4. ASSUME NEW finalRead \in Activity, NEW retired \in BOOLEAN, Held(finalRead, retired) \/ Restart(finalRead, retired) PROVE Safe'
  BY <1>1, <2>4 DEF Held, Restart, Quiet, Safe, OnlyKept, ScansQuiet, SettledOnly, RestartAuthorized, IntegrationsClear, Live
  <2>5. Close \/ Late \/ UNCHANGED vars => Safe'
  BY <1>1 DEF Close, Late, vars, Safe, OnlyKept, ScansQuiet, SettledOnly, RestartAuthorized, IntegrationsClear, Live
  <2>6. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <1>1 DEF Next
<1>2. QED BY <1>1

THEOREM AlwaysSafe == Spec => []Safe
BY InitSafe, StepSafe, PTL DEF Spec

\* words: A closed or restarted job can never re-arm itself, and its restart decision cannot change.
TerminalStep == (~(phase \in Live)) => UNCHANGED <<phase, decision>>
TerminalOnly == [][TerminalStep]_vars
THEOREM AlwaysTerminal == Spec => TerminalOnly
<1>1. [Next]_vars => [TerminalStep]_vars
BY DEF Next, TerminalStep, Live, vars, Skip, Scan, Retry, Candidate, Veto, Held, Restart, Close, Late
<1>2. QED BY <1>1, PTL DEF Spec, TerminalOnly
====
