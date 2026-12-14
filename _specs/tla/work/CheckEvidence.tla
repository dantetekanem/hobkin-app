---- MODULE CheckEvidence ----
\* models: packages/hobkin/src/cli/work/evidence.mjs, packages/hobkin/src/cli/work/proof-lane.mjs, packages/hobkin/src/cli/work/build-pulse-run.mjs
\* words: One check of one project, kept by content. Full passes back clean reads and landings, filtered passes never satisfy full reads or landings, filtered failures still count as failures, and an out-of-order stale pass never erases a newer failure.
EXTENDS Naturals, TLAPS
CONSTANTS Trees, Good
ASSUME GoodAreTrees == Good \subseteq Trees
VARIABLES hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, filteredPass, filteredFail, skipped, staleIgnored, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested
vars == <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, filteredPass, filteredFail, skipped, staleIgnored, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested>>

\* words: A reader that takes only clean checkouts leaves out the agent's own run in its tree, while still counting filtered failures.
FailedAt(clean, t) == t \in hostFail \/ t \in laneFail \/ t \in filteredFail \/ (~clean /\ t \in ownFail)
\* words: A full-scope pass from any source the reader takes; filtered passes are never eligible for a full read.
PassedAt(clean, t) == t \in hostPass \/ t \in lanePass \/ (~clean /\ t \in ownPass)
\* words: Failed wins over passed across sources, and with neither the answer is unknown.
Verdict(clean, t) == IF FailedAt(clean, t) THEN "failed" ELSE IF PassedAt(clean, t) THEN "passed" ELSE "unknown"

\* words: Every value is of its kind: sets of trees, one tree, an answer, and booleans.
TypeOK == /\ hostPass \subseteq Trees /\ hostFail \subseteq Trees /\ lanePass \subseteq Trees /\ laneFail \subseteq Trees
          /\ ownPass \subseteq Trees /\ ownFail \subseteq Trees /\ filteredPass \subseteq Trees /\ filteredFail \subseteq Trees
          /\ everFailed \subseteq Trees /\ ran \subseteq Trees /\ reran \subseteq Trees
          /\ skipped \in BOOLEAN /\ staleIgnored \in BOOLEAN
          /\ cur \in Trees /\ answerTree \in Trees /\ landedTree \in Trees
          /\ answer \in {"unknown", "passed", "failed"}
          /\ answerClean \in BOOLEAN /\ landed \in BOOLEAN /\ rested \in BOOLEAN

\* words: The change has some tree, nothing is known about any tree, and nothing was read or landed.
Init == /\ hostPass = {} /\ hostFail = {} /\ lanePass = {} /\ laneFail = {} /\ ownPass = {} /\ ownFail = {}
        /\ filteredPass = {} /\ filteredFail = {} /\ everFailed = {} /\ ran = {} /\ reran = {}
        /\ skipped = FALSE /\ staleIgnored = FALSE
        /\ cur \in Trees /\ answerTree = cur /\ landedTree = cur
        /\ answer = "unknown" /\ answerClean = FALSE /\ landed = FALSE /\ rested = FALSE

\* code: packages/hobkin/src/cli/work/evidence.mjs:332
\* words: A strictly newer full-scope host pass on a good tree replaces an older host result for that tree.
HostPassed(t) == /\ ~landed /\ t \in Good
                 /\ hostPass' = hostPass \cup {t} /\ hostFail' = hostFail \ {t}
                 /\ UNCHANGED <<lanePass, laneFail, ownPass, ownFail, filteredPass, filteredFail, skipped, staleIgnored, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/evidence.mjs:332
\* words: The code host's checks fail on a tree; the newest host result replaces its older one.
HostFailed(t) == /\ ~landed /\ t \in Trees
                 /\ hostFail' = hostFail \cup {t} /\ hostPass' = hostPass \ {t} /\ everFailed' = everFailed \cup {t}
                 /\ UNCHANGED <<lanePass, laneFail, ownPass, ownFail, filteredPass, filteredFail, skipped, staleIgnored, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/evidence.mjs:108
\* words: An out-of-order stale pass arriving after a newer failure on the same tree does not erase the failure or grant a pass.
HostStalePassed(t) == /\ ~landed /\ t \in hostFail
                      /\ staleIgnored' = TRUE
                      /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, filteredPass, filteredFail, skipped, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/evidence.mjs:321
\* words: A host check that is skipped, cancelled, unfinished, unplaced, or from a truncated list writes no pass or failure.
HostSkipped(t) == /\ ~landed /\ t \in Trees
                  /\ skipped' = TRUE
                  /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, filteredPass, filteredFail, staleIgnored, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/evidence.mjs:136
\* words: A filtered test pass may succeed on any tree, good or bad, and is recorded only as filtered: it never enters full-scope pass sets or erases failures.
FilteredPass(t) == /\ ~landed /\ t \in Trees /\ t \notin filteredFail
                   /\ filteredPass' = filteredPass \cup {t}
                   /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, filteredFail, skipped, staleIgnored, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/evidence.mjs:197
\* words: A filtered test failure still counts as a failure for full-scope reads and remembers the failure.
FilteredFail(t) == /\ ~landed /\ t \in Trees
                   /\ filteredFail' = filteredFail \cup {t} /\ filteredPass' = filteredPass \ {t} /\ everFailed' = everFailed \cup {t}
                   /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, skipped, staleIgnored, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/build-pulse-run.mjs:566
\* words: The agent's own full-scope run in its workspace passes, on any tree; a clean reader never relies on it.
OwnPassed(t) == /\ ~landed /\ t \in Trees
                /\ ownPass' = ownPass \cup {t} /\ ownFail' = ownFail \ {t}
                /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, filteredPass, filteredFail, skipped, staleIgnored, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/build-pulse-run.mjs:566
\* words: The agent's own run in its tree fails.
OwnFailed(t) == /\ ~landed /\ t \in Trees
                /\ ownFail' = ownFail \cup {t} /\ ownPass' = ownPass \ {t}
                /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, filteredPass, filteredFail, skipped, staleIgnored, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/proof-lane.mjs:556
\* words: The change gets another tree: a new commit, or the default branch moved under it.
Commit(t) == /\ ~landed /\ t \in Trees /\ t # cur
             /\ cur' = t
             /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, filteredPass, filteredFail, skipped, staleIgnored, everFailed, answer, answerTree, answerClean, ran, reran, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/evidence.mjs:190
\* words: A reader asks what is known at full scope for the tree the change has now, from the sources it takes.
Read(clean) == /\ ~landed
               /\ answer' = Verdict(clean, cur) /\ answerTree' = cur /\ answerClean' = clean
               /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, filteredPass, filteredFail, skipped, staleIgnored, everFailed, cur, ran, reran, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/proof-lane.mjs:476
\* words: The lane read this tree as not passed, runs the full check in its clean checkout and it passes.
RunPasses == /\ ~landed /\ answerClean /\ answerTree = cur /\ answer # "passed"
             /\ cur \in Good
             /\ lanePass' = lanePass \cup {cur} /\ laneFail' = laneFail \ {cur}
             /\ ran' = ran \cup {cur} /\ reran' = IF cur \in ran THEN reran \cup {cur} ELSE reran
             /\ answer' = "passed"
             /\ UNCHANGED <<hostPass, hostFail, ownPass, ownFail, filteredPass, filteredFail, skipped, staleIgnored, everFailed, cur, answerTree, answerClean, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/proof-lane.mjs:476
\* words: The lane read this tree as not passed, runs the full check and it fails.
RunFails == /\ ~landed /\ answerClean /\ answerTree = cur /\ answer # "passed"
            /\ laneFail' = laneFail \cup {cur} /\ lanePass' = lanePass \ {cur} /\ everFailed' = everFailed \cup {cur}
            /\ ran' = ran \cup {cur} /\ reran' = IF cur \in ran THEN reran \cup {cur} ELSE reran
            /\ answer' = "failed"
            /\ UNCHANGED <<hostPass, hostFail, ownPass, ownFail, filteredPass, filteredFail, skipped, staleIgnored, cur, answerTree, answerClean, landed, landedTree, rested>>

\* code: packages/hobkin/src/cli/work/proof-lane.mjs:570
\* words: The change lands on a full-scope clean pass read or made for the tree it has now.
Land == /\ ~landed /\ answerClean /\ answerTree = cur /\ answer = "passed"
        /\ landed' = TRUE /\ landedTree' = cur
        /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, filteredPass, filteredFail, skipped, staleIgnored, everFailed, cur, answer, answerTree, answerClean, ran, reran, rested>>

\* code: packages/hobkin/src/cli/work/proof-lane.mjs:135
\* words: Once it landed, nothing more happens to this change.
Rest == /\ landed
        /\ rested' = TRUE
        /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, filteredPass, filteredFail, skipped, staleIgnored, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree>>

\* words: Sources report full, filtered, skipped, or stale results; the change moves; readers read; the lane runs and lands.
Next == \/ \E t \in Trees : HostPassed(t) \/ HostFailed(t) \/ HostStalePassed(t) \/ HostSkipped(t) \/ FilteredPass(t) \/ FilteredFail(t) \/ OwnPassed(t) \/ OwnFailed(t) \/ Commit(t)
        \/ \E clean \in BOOLEAN : Read(clean)
        \/ RunPasses \/ RunFails \/ Land \/ Rest

\* words: Allow any sequence of modeled check evidence steps and stuttering steps.
Spec == Init /\ [][Next]_vars

\* words: A clean checkout's full pass is only ever kept for a tree where the check passes.
CleanPassTrue == hostPass \subseteq Good /\ lanePass \subseteq Good
\* words: A clean full-scope reader's pass is of a tree where the check passes, never backed by a filtered pass or workspace pass.
AnswerBacked == (answerClean /\ answer = "passed") => answerTree \in Good
\* words: What landed is a tree where the check passes.
LandedIsGood == landed => landedTree \in Good
\* words: Every clean failure, including filtered failures, is remembered as one.
FailsAreKept == hostFail \subseteq everFailed /\ laneFail \subseteq everFailed /\ filteredFail \subseteq everFailed
\* words: A tree the lane ran and that never failed still has the lane's pass.
RanPassStays == \A t \in ran : t \in everFailed \/ t \in lanePass
\* words: A clean read that was not a pass, for a tree that never failed, is of a tree the lane has not run.
UnreadIsUnrun == (answerClean /\ answer # "passed" /\ answerTree \notin everFailed) => answerTree \notin ran
\* words: The lane runs a tree a second time only when a clean checkout said it failed there.
RunsOnce == reran \subseteq everFailed
\* words: Full clean verdicts require a full clean pass and always fail when a host or filtered failure stands.
FullReadVerdictSound ==
  \A t \in Trees :
    /\ (Verdict(TRUE, t) = "passed" => ((t \in hostPass \/ t \in lanePass) /\ t \notin hostFail /\ t \notin laneFail /\ t \notin filteredFail))
    /\ (t \in filteredFail => Verdict(TRUE, t) = "failed")
    /\ (t \in hostFail => Verdict(TRUE, t) = "failed")

\* words: Full inductive safety invariant of check evidence.
Safe == TypeOK /\ CleanPassTrue /\ AnswerBacked /\ LandedIsGood /\ FailsAreKept /\ RanPassStays /\ UnreadIsUnrun /\ RunsOnce

THEOREM InitialSafety == Init => Safe
  BY GoodAreTrees DEF Init, Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce

THEOREM PreserveSafety == Safe /\ [Next]_vars => Safe'
<1> SUFFICES ASSUME Safe, [Next]_vars PROVE Safe'
  OBVIOUS
<1>1. ASSUME NEW t \in Trees, HostPassed(t) PROVE Safe'
  BY <1>1, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, HostPassed
<1>2. ASSUME NEW t \in Trees, HostFailed(t) PROVE Safe'
  BY <1>2, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, HostFailed
<1>3. ASSUME NEW t \in Trees, HostStalePassed(t) PROVE Safe'
  BY <1>3, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, HostStalePassed
<1>4. ASSUME NEW t \in Trees, HostSkipped(t) PROVE Safe'
  BY <1>4, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, HostSkipped
<1>5. ASSUME NEW t \in Trees, FilteredPass(t) PROVE Safe'
  BY <1>5, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, FilteredPass
<1>6. ASSUME NEW t \in Trees, FilteredFail(t) PROVE Safe'
  BY <1>6, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, FilteredFail
<1>7. ASSUME NEW t \in Trees, OwnPassed(t) PROVE Safe'
  BY <1>7, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, OwnPassed
<1>8. ASSUME NEW t \in Trees, OwnFailed(t) PROVE Safe'
  BY <1>8, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, OwnFailed
<1>9. ASSUME NEW t \in Trees, Commit(t) PROVE Safe'
  BY <1>9, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, Commit
<1>10. ASSUME NEW clean \in BOOLEAN, Read(clean) PROVE Safe'
  BY <1>10, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, Read, Verdict, FailedAt, PassedAt
<1>11. CASE RunPasses
  BY <1>11, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, RunPasses
<1>12. CASE RunFails
  BY <1>12, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, RunFails
<1>13. CASE Land
  BY <1>13, GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, Land
<1>14. CASE Rest
  BY <1>14 DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, Rest, vars
<1>15. CASE UNCHANGED vars
  BY <1>15 DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, vars
<1>16. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
  BY InitialSafety, PreserveSafety, PTL DEF Spec

THEOREM AlwaysFullReadVerdictSound == Spec => []FullReadVerdictSound
<1>1. Safe => FullReadVerdictSound
  BY DEF Safe, TypeOK, FullReadVerdictSound, Verdict, FailedAt, PassedAt
<1>2. QED
  BY AlwaysSafe, <1>1, PTL
====
