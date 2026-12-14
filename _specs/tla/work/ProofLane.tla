---- MODULE ProofLane ----
\* models: packages/hobkin/src/cli/work/proof-lane.mjs, packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/tree.mjs, packages/hobkin/src/cli/work/evidence.mjs, packages/hobkin/src/cli/work/build-settings.mjs
\* words: The proof lane lands proof work (models, mixed model+test changes, or tests alone when safety work is on) only at a built commit whose models hold and whose tests pass without skipped or todo cases while nothing moved since.
EXTENDS Naturals, TLAPS
CONSTANTS MaxMoves, ModelsHold, TestsPass, TestsNoSkips, Changes
VARIABLES tip, head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, mode, safety, usedRead, rested
vars == <<tip, head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, mode, safety, usedRead, rested>>

\* words: Each commit the lane could build, named by how far the default branch and the branch have moved.
Commits == (0..MaxMoves) \X (0..MaxMoves)
\* words: For the model check, the change's models hold at every other commit, so some checks pass and some fail.
HoldAtEvenSums == {pair \in Commits : (pair[1] + pair[2]) % 2 = 0}
\* words: For the model check, the change's tests fail wherever the branch moved once, so a model can hold where a test fails and the other way round.
PassUnlessHeadOne == {pair \in Commits : pair[2] # 1}
\* words: For the model check, tests have skipped or todo cases at (2, 0) even though models hold and no test failed there.
NoSkipsUnlessTipTwoZero == {pair \in Commits : ~(pair[1] = 2 /\ pair[2] = 0)}
\* words: For the model check, the branch holds models with notes, mixed models and tests, tests alone, or tests with code.
SomeChanges == {{"model", "cfg", "note"}, {"model", "cfg", "test"}, {"test"}, {"test", "code"}}
\* words: A test run strictly passes only when tests pass and zero cases are skipped or todo.
StrictTestsPass == TestsPass \cap TestsNoSkips
\* words: Whether a change includes a model or cfg that must be checked.
HasModels(c) == c \cap {"model", "cfg"} # {}
\* words: Whether a change includes a test file that must pass without skips, even when a model is also present.
HasTests(c) == "test" \in c
\* words: A commit satisfies a proof change iff its models hold (when models changed) and its tests strictly pass without skips (when tests changed).
GoodFor(c, p) == (HasModels(c) => p \in ModelsHold) /\ (HasTests(c) => p \in StrictTestsPass)
\* words: Proof work holds only models, cfgs, notes and tests, with at least one model or cfg, or, where the user turned safety work on, one test, so tests alone are proof work only there and code never is.
ProofWork(c, s) == c \subseteq {"model", "cfg", "note", "test"} /\ c \cap (IF s THEN {"model", "cfg", "test"} ELSE {"model", "cfg"}) # {}

\* words: The default branch and the branch start where they are, holding some change, with nothing built, checked, kept or landed, checks starting in again mode, and safety work on or off.
Init == /\ tip = 0 /\ head = 0 /\ change \in Changes
        /\ made = FALSE /\ madeTip = 0 /\ madeHead = 0 /\ madeChange = {} /\ passed = FALSE
        /\ done = FALSE /\ doneTip = 0 /\ doneHead = 0 /\ doneChange = {}
        /\ kept = {} /\ mode = "again" /\ safety \in BOOLEAN /\ usedRead = FALSE /\ rested = FALSE

\* code: packages/hobkin/src/cli/work/proof-lane.mjs:556
\* words: The lane builds the commit that would land from the default branch and the branch as they stand, with what the branch holds, and no check of it has passed yet.
Build == /\ ~done
         /\ made' = TRUE /\ madeTip' = tip /\ madeHead' = head /\ madeChange' = change /\ passed' = FALSE
         /\ UNCHANGED <<tip, head, change, done, doneTip, doneHead, doneChange, kept, mode, safety, usedRead, rested>>

\* code: packages/hobkin/src/cli/work/proof-lane.mjs:511
\* words: hobkin checks proof work at the built commit: every changed model and every changed test (rejecting skipped or todo cases), never skipping tests when a model is present, and keeps a strict test pass for that commit.
Check == /\ made /\ ~done /\ ProofWork(madeChange, safety)
         /\ (mode = "again" \/ ~HasTests(madeChange) \/ <<madeTip, madeHead>> \notin kept)
         /\ passed' = GoodFor(madeChange, <<madeTip, madeHead>>)
         /\ kept' = IF HasTests(madeChange) /\ GoodFor(madeChange, <<madeTip, madeHead>>)
                    THEN kept \cup {<<madeTip, madeHead>>}
                    ELSE kept
         /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, done, doneTip, doneHead, doneChange, mode, safety, usedRead, rested>>

\* code: packages/hobkin/src/cli/work/proof-lane.mjs:475
\* words: Where checks run once, a test file a clean checkout already strictly passed for that commit may be read from the ledger while any changed models are still checked.
Read == /\ made /\ ~done /\ ProofWork(madeChange, safety)
        /\ HasTests(madeChange)
        /\ mode = "once" /\ <<madeTip, madeHead>> \in kept
        /\ passed' = (HasModels(madeChange) => <<madeTip, madeHead>> \in ModelsHold)
        /\ usedRead' = TRUE
        /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, done, doneTip, doneHead, doneChange, kept, mode, safety, rested>>

\* code: packages/hobkin/src/cli/work/controls.mjs:577
\* words: The checked commit lands only while the default branch and the branch are still where it was built from.
Land == /\ made /\ passed /\ ~done
        /\ madeTip = tip /\ madeHead = head
        /\ done' = TRUE /\ doneTip' = madeTip /\ doneHead' = madeHead /\ doneChange' = madeChange
        /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, passed, kept, mode, safety, usedRead, rested>>

\* code: packages/hobkin/src/cli/work/tree.mjs:435
\* words: Other work lands on the default branch while the lane works.
TipMoves == /\ tip < MaxMoves /\ tip' = tip + 1
            /\ UNCHANGED <<head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, mode, safety, usedRead, rested>>

\* code: packages/hobkin/src/cli/work/director.mjs:1040
\* words: A run commits to the branch while the lane works, and what the branch holds may change with it, code included.
HeadMoves == /\ head < MaxMoves /\ ~done /\ head' = head + 1 /\ change' \in Changes
             /\ UNCHANGED <<tip, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, mode, safety, usedRead, rested>>

\* code: packages/hobkin/src/cli/work/evidence.mjs:332
\* words: Another clean checkout records a full-scope test pass without skips for the commit as it stands now.
OtherPass == /\ ~done /\ <<tip, head>> \in StrictTestsPass
             /\ kept' = kept \cup {<<tip, head>>}
             /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, mode, safety, usedRead, rested>>

\* code: packages/hobkin/src/cli/work/build-settings.mjs:54
\* words: The user says at any time whether a check that passed runs again or is read once it passed.
Switch == /\ ~done
          /\ mode' = IF mode = "again" THEN "once" ELSE "again"
          /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, safety, usedRead, rested>>

\* code: packages/hobkin/src/cli/work/proof-lane.mjs:135
\* words: Once it landed, the lane has nothing more to do with this change.
Rest == /\ done
        /\ rested' = TRUE
        /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, mode, safety, usedRead>>

\* words: The lane builds, checks or reads, and lands, while the default branch, the branch, what is kept and the user's setting may change under it.
Next == Build \/ Check \/ Read \/ Land \/ TipMoves \/ HeadMoves \/ OtherPass \/ Switch \/ Rest

\* words: Allow any sequence of lane steps and stuttering steps.
Spec == Init /\ [][Next]_vars

\* words: A kept test pass is only ever held for a commit where the tests strictly pass without skipped or todo cases.
KeptIsTrue == kept \subseteq StrictTestsPass
\* words: A pass is only ever held for a built commit that satisfies every changed model and every changed test without skips.
PassIsOfTheBuilt == passed => (made /\ GoodFor(madeChange, <<madeTip, madeHead>>))
\* words: A pass is only ever held for proof work.
PassIsOfProofWork == passed => ProofWork(madeChange, safety)
\* words: What landed is a commit that satisfies every changed model and every changed test without skips.
OnlyChecked == done => GoodFor(doneChange, <<doneTip, doneHead>>)
\* words: What landed is proof work, tests alone only where safety work is on, and never code.
OnlyProofWork == done => ProofWork(doneChange, safety)
\* words: A mixed model+test change lands only when BOTH its models hold and its tests strictly pass without skips.
MixedChecksBoth == (done /\ HasModels(doneChange) /\ HasTests(doneChange)) => (<<doneTip, doneHead>> \in ModelsHold /\ <<doneTip, doneHead>> \in StrictTestsPass)
\* words: No landed change with tests ever had skipped or todo test cases.
NoSkippedTestsLand == (done /\ HasTests(doneChange)) => <<doneTip, doneHead>> \in TestsNoSkips
\* words: Full inductive safety invariant of the proof lane.
Safe == KeptIsTrue /\ PassIsOfTheBuilt /\ PassIsOfProofWork /\ OnlyChecked /\ OnlyProofWork

THEOREM InitialSafety == Init => Safe
  BY DEF Init, Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork

THEOREM PreserveSafety == Safe /\ [Next]_vars => Safe'
<1> SUFFICES ASSUME Safe, [Next]_vars PROVE Safe'
  OBVIOUS
<1>1. CASE Build
  BY <1>1 DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Build
<1>2. CASE Check
  BY <1>2 DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Check, GoodFor
<1>3. CASE Read
  BY <1>3 DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Read, GoodFor
<1>4. CASE Land
  BY <1>4 DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Land
<1>5. CASE TipMoves
  BY <1>5 DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, TipMoves
<1>6. CASE HeadMoves
  BY <1>6 DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, HeadMoves
<1>7. CASE OtherPass
  BY <1>7 DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, OtherPass
<1>8. CASE Switch
  BY <1>8 DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Switch
<1>9. CASE Rest
  BY <1>9 DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Rest, vars
<1>10. CASE UNCHANGED vars
  BY <1>10 DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, vars
<1>11. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
  BY InitialSafety, PreserveSafety, PTL DEF Spec

THEOREM AlwaysMixedAndNoSkips == Spec => [](MixedChecksBoth /\ NoSkippedTestsLand)
<1>1. Safe => (MixedChecksBoth /\ NoSkippedTestsLand)
  BY DEF Safe, OnlyChecked, MixedChecksBoth, NoSkippedTestsLand, GoodFor, StrictTestsPass
<1>2. QED
  BY AlwaysSafe, <1>1, PTL
====
