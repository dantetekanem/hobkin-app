---- MODULE NativeMacTurn ----
\* models: packages/hobkin/src/cli/native-mac/dispatch.mjs, packages/hobkin/src/cli/native-mac/worker.mjs, packages/hobkin/src/cli/native-mac/agent.mjs, packages/hobkin/src/cli/native-mac/grant.mjs, packages/hobkin/src/cli/native-mac/delivery.mjs
\* words: One durable assignment on its approved Mac: a committed project or the Mac's own Poetry directory. A lost reply never authorizes a second execution.
EXTENDS Naturals, TLAPS

VARIABLES host, worker, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry
vars == <<host, worker, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>
\* A project sends a snapshot only on turn one. Home never sends a project, even on turn one.
TypeOK == /\ host \in {"admitted","fenced","sent","lookup","settling","delivered","failed","cancelled"}
          /\ worker \in {"none","claimed","running","draining","clean","failed","stopped","unknown"}
          /\ current \in BOOLEAN /\ stop \in BOOLEAN /\ sent \in BOOLEAN /\ authorized \in BOOLEAN
          /\ runs \in Nat /\ receipt \in {"none","good","bad","stopped"}
          /\ scope \in {"snapshot","reuse","poetry"} /\ payload \in {"none","snapshot","reuse","poetry"}
          /\ inPoetry \in BOOLEAN
Init == /\ host = "admitted" /\ worker = "none" /\ current = TRUE /\ stop = FALSE
        /\ sent = FALSE /\ authorized = FALSE /\ runs = 0 /\ receipt = "none"
        /\ scope \in {"snapshot","reuse","poetry"} /\ payload = "none" /\ inPoetry = FALSE

\* code: packages/hobkin/src/cli/native-mac/dispatch.mjs:45
\* words: Persist the submission before first contact.
Fence ==
  /\ host = "admitted" /\ ~stop /\ current
  /\ host' = "fenced"
  /\ UNCHANGED <<worker, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/grant.mjs:38
\* words: A stale checkout, target or authority fails the final dispatch check.
Drift ==
  /\ current /\ host \in {"admitted","fenced","sent","lookup"}
  /\ current' = FALSE
  /\ UNCHANGED <<host, worker, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/dispatch.mjs:57
\* words: A project turn sends a checked snapshot once, then reuses it. Home never enters this action.
Transfer ==
  /\ scope \in {"snapshot","reuse"} /\ host = "fenced" /\ current /\ ~stop
  /\ host' = "sent" /\ sent' = TRUE /\ authorized' = current
  /\ payload' = IF scope = "snapshot" THEN "snapshot" ELSE "reuse"
  /\ UNCHANGED <<worker, current, stop, runs, receipt, scope, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/dispatch.mjs:34
\* words: Home sends the task for Poetry, without a local checkout or revision.
TransferHome ==
  /\ scope = "poetry" /\ host = "fenced" /\ current /\ ~stop
  /\ host' = "sent" /\ sent' = TRUE /\ authorized' = current /\ payload' = "poetry"
  /\ UNCHANGED <<worker, current, stop, runs, receipt, scope, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:33
\* words: A restarted coordinator asks for the saved receipt only, even if it crashed before transfer.
Recover ==
  /\ host \in {"fenced","sent"}
  /\ host' = "lookup"
  /\ UNCHANGED <<worker, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/dispatch.mjs:66
\* words: A stop can race the spawn or the receipt up to the final decision.
Cancel ==
  /\ ~stop /\ host \in {"admitted","fenced","sent","lookup"}
  /\ stop' = TRUE
  /\ UNCHANGED <<host, worker, current, sent, authorized, runs, receipt, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/dispatch.mjs:30
\* words: No worker ran and the stop won before transfer.
StopBeforeSend ==
  /\ stop /\ host \in {"admitted","fenced"}
  /\ host' = "cancelled"
  /\ UNCHANGED <<worker, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:45
\* words: Only the first creator of this private turn directory can start a process.
Claim ==
  /\ sent /\ worker = "none"
  /\ worker' = "claimed"
  /\ UNCHANGED <<host, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/agent.mjs:168
\* words: A stop in transit need not have reached the worker before the spawn.
Start ==
  /\ worker = "claimed"
  /\ inPoetry' = (payload = "poetry")
  /\ worker' = "running" /\ runs' = runs + 1
  /\ UNCHANGED <<host, current, stop, sent, authorized, receipt, scope, payload>>

\* code: packages/hobkin/src/cli/native-mac/agent.mjs:206
\* words: Exit, timeout, output limit or cancellation all enter process-group cleanup.
Drain ==
  /\ worker = "running"
  /\ worker' = "draining"
  /\ UNCHANGED <<host, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/agent.mjs:209
\* words: Failed cleanup or hard process loss cannot produce success or a confirmed stop.
CleanupUnknown ==
  /\ worker \in {"draining","running"}
  /\ worker' = "unknown" /\ receipt' = "bad"
  /\ UNCHANGED <<host, current, stop, sent, authorized, runs, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:114
\* words: The worker saw the abort before spawn or drained the process group.
WorkerStop ==
  /\ worker \in {"claimed","draining"}
  /\ worker' = "stopped" /\ receipt' = "stopped"
  /\ UNCHANGED <<host, current, stop, sent, authorized, runs, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:119
\* words: Successful group cleanup and complete output leave a usable receipt.
Good ==
  /\ worker = "draining"
  /\ worker' = "clean" /\ receipt' = "good"
  /\ UNCHANGED <<host, current, stop, sent, authorized, runs, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/worker.mjs:114
\* words: A busy slot, missing file, bad return or incomplete answer cannot publish.
Bad ==
  /\ worker \in {"draining","claimed"}
  /\ worker' = "failed" /\ receipt' = "bad"
  /\ UNCHANGED <<host, current, stop, sent, authorized, runs, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/dispatch.mjs:68
\* words: Only a matching acknowledgement confirms a requested stop after transfer.
ConfirmStop ==
  /\ host \in {"sent","lookup"} /\ current /\ stop /\ receipt = "stopped"
  /\ host' = "cancelled"
  /\ UNCHANGED <<worker, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/dispatch.mjs:64
\* words: Only a bound answer with no pending stop can enter delivery.
Accept ==
  /\ host \in {"sent","lookup"} /\ current /\ ~stop /\ receipt = "good"
  /\ host' = "settling"
  /\ UNCHANGED <<worker, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/delivery.mjs:64
\* words: Publish only verified, bounded files to a new private folder outside the checkout.
Publish ==
  /\ host = "settling"
  /\ host' = "delivered"
  /\ UNCHANGED <<worker, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>

\* code: packages/hobkin/src/cli/native-mac/dispatch.mjs:80
\* words: Unavailable Mac, changed approval, broken transport, mismatched data or failed delivery. No retry.
Refuse ==
  /\ host \in {"admitted","fenced","sent","lookup","settling"}
  /\ host' = "failed"
  /\ UNCHANGED <<worker, current, stop, sent, authorized, runs, receipt, scope, payload, inPoetry>>

Next == Fence \/ Drift \/ Transfer \/ TransferHome \/ Recover \/ Cancel \/ StopBeforeSend \/ Claim \/ Start \/ Drain \/ CleanupUnknown \/ WorkerStop \/ Good \/ Bad \/ ConfirmStop \/ Accept \/ Publish \/ Refuse
Spec == Init /\ [][Next]_vars

\* The first send records what was true at transfer, not whether the grant is still valid later.
AuthorizedSource == /\ sent = authorized
                    /\ (host \in {"admitted","fenced"} => ~sent)
                    /\ (~sent => worker = "none")
\* No snapshot is sent from Home, no fallback to a local project, and only Home starts in Poetry.
ScopeMatches == /\ (~sent => payload = "none")
                /\ (sent => payload = scope)
                /\ (scope = "poetry" => payload # "snapshot")
                /\ inPoetry = (runs = 1 /\ scope = "poetry")
\* A claim cannot return to the unused state, even if the connection fails.
SingleExecution == /\ runs \in {0,1}
                   /\ (worker \in {"none","claimed"} => runs = 0)
                   /\ (worker \in {"running","draining","clean","unknown"} => runs = 1)
ReceiptAfterCleanup == /\ (receipt = "good" => worker = "clean")
                       /\ (receipt = "stopped" => worker = "stopped")
OnlyVerified == host \in {"settling","delivered"} => (sent /\ ~stop /\ receipt = "good" /\ runs = 1)
NoFalseStop == host = "cancelled" => (stop /\ (~sent \/ receipt = "stopped"))
Safe == TypeOK /\ AuthorizedSource /\ ScopeMatches /\ SingleExecution /\ ReceiptAfterCleanup /\ OnlyVerified /\ NoFalseStop

LEMMA StartSafe == Init => Safe
  BY DEF Init, Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop

LEMMA StaySafe == Safe /\ [Next]_vars => Safe'
<1>1. Safe /\ Fence => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Fence
<1>2. Safe /\ Drift => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Drift
<1>3. Safe /\ Transfer => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Transfer
<1>4. Safe /\ Recover => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Recover
<1>5. Safe /\ Cancel => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Cancel
<1>6. Safe /\ StopBeforeSend => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, StopBeforeSend
<1>7. Safe /\ Claim => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Claim
<1>8. Safe /\ Start => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Start
<1>9. Safe /\ Drain => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Drain
<1>10. Safe /\ CleanupUnknown => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, CleanupUnknown
<1>11. Safe /\ WorkerStop => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, WorkerStop
<1>12. Safe /\ Good => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Good
<1>13. Safe /\ Bad => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Bad
<1>14. Safe /\ ConfirmStop => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, ConfirmStop
<1>15. Safe /\ Accept => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Accept
<1>16. Safe /\ Publish => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Publish
<1>17. Safe /\ Refuse => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, Refuse
<1>18. Safe /\ TransferHome => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, TransferHome
<1>19. Safe /\ UNCHANGED vars => Safe'
  BY DEF Safe, TypeOK, AuthorizedSource, ScopeMatches, SingleExecution, ReceiptAfterCleanup, OnlyVerified, NoFalseStop, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
  BY StartSafe, StaySafe, PTL DEF Spec
====
