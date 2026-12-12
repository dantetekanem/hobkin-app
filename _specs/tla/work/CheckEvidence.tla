---- MODULE CheckEvidence ----
\* words: One check of one project, kept by content. Sources say how it ended on a tree, a reader answers from the sources it takes, the lane runs only what it did not read as passed, and a change lands only on a clean pass for the tree it has now.
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/work/evidence.mjs, packages/hobkin/src/cli/work/proof-lane.mjs, packages/hobkin/src/cli/work/build-pulse-run.mjs
CONSTANTS Trees, Good
ASSUME GoodAreTrees == Good \subseteq Trees
VARIABLES hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, skipped, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree
vars == <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, skipped, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree>>
\* words: A reader that takes only clean checkouts leaves out the agent's own run in its tree.
FailedAt(clean, t) == t \in hostFail \/ t \in laneFail \/ (~clean /\ t \in ownFail)
\* words: A pass from any source the reader takes.
PassedAt(clean, t) == t \in hostPass \/ t \in lanePass \/ (~clean /\ t \in ownPass)
\* words: Failed wins over passed across sources, and with neither the answer is unknown.
Verdict(clean, t) == IF FailedAt(clean, t) THEN "failed" ELSE IF PassedAt(clean, t) THEN "passed" ELSE "unknown"
\* words: Every value is of its kind: sets of trees, one tree, an answer, and yes or no.
TypeOK == /\ hostPass \subseteq Trees /\ hostFail \subseteq Trees /\ lanePass \subseteq Trees /\ laneFail \subseteq Trees
          /\ ownPass \subseteq Trees /\ ownFail \subseteq Trees /\ skipped \subseteq Trees /\ everFailed \subseteq Trees
          /\ ran \subseteq Trees /\ reran \subseteq Trees
          /\ cur \in Trees /\ answerTree \in Trees /\ landedTree \in Trees
          /\ answer \in {"unknown", "passed", "failed"}
          /\ answerClean \in BOOLEAN /\ landed \in BOOLEAN
\* words: The change has some tree, nothing is known about any tree, and nothing was read or landed.
Init == /\ hostPass = {} /\ hostFail = {} /\ lanePass = {} /\ laneFail = {} /\ ownPass = {} /\ ownFail = {}
        /\ skipped = {} /\ everFailed = {} /\ ran = {} /\ reran = {}
        /\ cur \in Trees /\ answerTree = cur /\ landedTree = cur
        /\ answer = "unknown" /\ answerClean = FALSE /\ landed = FALSE
\* code: packages/hobkin/src/cli/work/evidence.mjs:239
\* words: The code host's checks, or a paired machine, pass on a tree's own content: a job counts when its log shows its checkout ending on the commit, or on a merge of it into a base it holds. A clean checkout passes only where the check really passes.
HostPassed(t) == /\ ~landed /\ t \in Good
                 /\ hostPass' = hostPass \cup {t} /\ hostFail' = hostFail \ {t}
                 /\ UNCHANGED <<lanePass, laneFail, ownPass, ownFail, skipped, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree>>
\* code: packages/hobkin/src/cli/work/evidence.mjs:239
\* words: The code host's checks, or a paired machine, fail on a tree: for a real fault or a flaky run. The newest result of a source replaces its older one.
HostFailed(t) == /\ ~landed /\ t \in Trees
                 /\ hostFail' = hostFail \cup {t} /\ hostPass' = hostPass \ {t} /\ everFailed' = everFailed \cup {t}
                 /\ UNCHANGED <<lanePass, laneFail, ownPass, ownFail, skipped, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree>>
\* code: packages/hobkin/src/cli/work/evidence.mjs:228
\* words: A host check is skipped, cancelled, has not ended, or ran on content hobkin cannot show is the commit's, such as a pull request merged with a base GitHub does not name, good or not: nothing is written. So is a pass that cannot be shown whole, where a run of its name could not be placed or the host listed more runs than were read.
HostSkipped(t) == /\ ~landed /\ t \in Trees
                  /\ skipped' = skipped \cup {t}
                  /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree>>
\* code: packages/hobkin/src/cli/work/build-pulse-run.mjs:566
\* words: The agent's own run in its tree passes, on any tree: a workspace can pass where a clean checkout would not. It is kept only when the line's exit code is the check's own, for a commit with nothing changed beside it.
OwnPassed(t) == /\ ~landed /\ t \in Trees
                /\ ownPass' = ownPass \cup {t} /\ ownFail' = ownFail \ {t}
                /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, skipped, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree>>
\* code: packages/hobkin/src/cli/work/build-pulse-run.mjs:566
\* words: The agent's own run in its tree fails.
OwnFailed(t) == /\ ~landed /\ t \in Trees
                /\ ownFail' = ownFail \cup {t} /\ ownPass' = ownPass \ {t}
                /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, skipped, everFailed, cur, answer, answerTree, answerClean, ran, reran, landed, landedTree>>
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:549
\* words: The change gets another tree: a new commit, or the default branch moved under it. What was read before is for the old tree.
Commit(t) == /\ ~landed /\ t \in Trees /\ t # cur
             /\ cur' = t
             /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, skipped, everFailed, answer, answerTree, answerClean, ran, reran, landed, landedTree>>
\* code: packages/hobkin/src/cli/work/evidence.mjs:103
\* words: A reader asks what is known for the tree the change has now, from the sources it takes.
Read(clean) == /\ ~landed
               /\ answer' = Verdict(clean, cur) /\ answerTree' = cur /\ answerClean' = clean
               /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, skipped, everFailed, cur, ran, reran, landed, landedTree>>
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:469
\* words: The lane read this tree as not passed, runs the check in its clean checkout and it passes: the result is kept and is the lane's answer.
RunPasses == /\ ~landed /\ answerClean /\ answerTree = cur /\ answer # "passed"
             /\ cur \in Good
             /\ lanePass' = lanePass \cup {cur} /\ laneFail' = laneFail \ {cur}
             /\ ran' = ran \cup {cur} /\ reran' = IF cur \in ran THEN reran \cup {cur} ELSE reran
             /\ answer' = "passed"
             /\ UNCHANGED <<hostPass, hostFail, ownPass, ownFail, skipped, everFailed, cur, answerTree, answerClean, landed, landedTree>>
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:469
\* words: The lane read this tree as not passed, runs the check and it fails, for a real fault or a flaky run.
RunFails == /\ ~landed /\ answerClean /\ answerTree = cur /\ answer # "passed"
            /\ laneFail' = laneFail \cup {cur} /\ lanePass' = lanePass \ {cur} /\ everFailed' = everFailed \cup {cur}
            /\ ran' = ran \cup {cur} /\ reran' = IF cur \in ran THEN reran \cup {cur} ELSE reran
            /\ answer' = "failed"
            /\ UNCHANGED <<hostPass, hostFail, ownPass, ownFail, skipped, cur, answerTree, answerClean, landed, landedTree>>
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:563
\* words: The change lands on a clean pass read or made for the tree it has now.
Land == /\ ~landed /\ answerClean /\ answerTree = cur /\ answer = "passed"
        /\ landed' = TRUE /\ landedTree' = cur
        /\ UNCHANGED <<hostPass, hostFail, lanePass, laneFail, ownPass, ownFail, skipped, everFailed, cur, answer, answerTree, answerClean, ran, reran>>
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:135
\* words: Once it landed, nothing more happens to this change.
Rest == landed /\ UNCHANGED vars
\* words: Sources report, the change moves, readers read, the lane runs what it must, and the change lands.
Next == \/ \E t \in Trees : HostPassed(t) \/ HostFailed(t) \/ HostSkipped(t) \/ OwnPassed(t) \/ OwnFailed(t) \/ Commit(t)
        \/ \E clean \in BOOLEAN : Read(clean)
        \/ RunPasses \/ RunFails \/ Land \/ Rest
\* words: A clean checkout's pass is only ever kept for a tree where the check passes. A skipped check on a bad tree never becomes one.
CleanPassTrue == hostPass \subseteq Good /\ lanePass \subseteq Good
\* words: A clean reader's pass is of a tree where the check passes, whichever source it came from.
AnswerBacked == (answerClean /\ answer = "passed") => answerTree \in Good
\* words: What landed is a tree where the check passes.
LandedIsGood == landed => landedTree \in Good
\* words: Every clean failure still kept is remembered as one.
FailsAreKept == hostFail \subseteq everFailed /\ laneFail \subseteq everFailed
\* words: A tree the lane ran and that never failed still has the lane's pass.
RanPassStays == \A t \in ran : t \in everFailed \/ t \in lanePass
\* words: A clean read that was not a pass, for a tree that never failed, is of a tree the lane has not run.
UnreadIsUnrun == (answerClean /\ answer # "passed" /\ answerTree \notin everFailed) => answerTree \notin ran
\* words: A check is not run again: the lane runs a tree a second time only when a clean checkout said it failed there.
RunsOnce == reran \subseteq everFailed
\* words: Reading first loses nothing: a pass is true, what lands is good, and the lane runs a tree once.
Safe == TypeOK /\ CleanPassTrue /\ AnswerBacked /\ LandedIsGood /\ FailsAreKept /\ RanPassStays /\ UnreadIsUnrun /\ RunsOnce
THEOREM InitialSafety == Init => Safe
BY GoodAreTrees DEF Init, Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce
THEOREM PreserveSafety == Safe /\ Next => Safe'
<1>1. ASSUME NEW t \in Trees PROVE Safe /\ HostPassed(t) => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, HostPassed
<1>2. ASSUME NEW t \in Trees PROVE Safe /\ HostFailed(t) => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, HostFailed
<1>3. ASSUME NEW t \in Trees PROVE Safe /\ HostSkipped(t) => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, HostSkipped
<1>4. ASSUME NEW t \in Trees PROVE Safe /\ OwnPassed(t) => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, OwnPassed
<1>5. ASSUME NEW t \in Trees PROVE Safe /\ OwnFailed(t) => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, OwnFailed
<1>6. ASSUME NEW t \in Trees PROVE Safe /\ Commit(t) => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, Commit
<1>7. ASSUME NEW clean \in BOOLEAN PROVE Safe /\ Read(clean) => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, Read, Verdict, FailedAt, PassedAt
<1>8. Safe /\ RunPasses => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, RunPasses
<1>9. Safe /\ RunFails => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, RunFails
<1>10. Safe /\ Land => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, Land
<1>11. Safe /\ Rest => Safe'
  BY GoodAreTrees DEF Safe, TypeOK, CleanPassTrue, AnswerBacked, LandedIsGood, FailsAreKept, RanPassStays, UnreadIsUnrun, RunsOnce, Rest, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11 DEF Next
====
