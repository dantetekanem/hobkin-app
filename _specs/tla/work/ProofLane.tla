---- MODULE ProofLane ----
\* words: The proof lane lands a change by itself only when it is proof work, tests alone included where the user turned safety work on, only at a commit it built and checked, and only while nothing moved since. A test a clean checkout already passed for that commit may be read instead of run.
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/work/proof-lane.mjs, packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/tree.mjs, packages/hobkin/src/cli/work/evidence.mjs, packages/hobkin/src/cli/work/build-settings.mjs
CONSTANTS MaxMoves, ModelsHold, TestsPass, Changes
VARIABLES tip, head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, mode, safety
vars == <<tip, head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, mode, safety>>
\* words: Each commit the lane could build, named by how far the default branch and the branch have moved.
Commits == (0..MaxMoves) \X (0..MaxMoves)
\* words: For the model check, the change's models hold at every other commit, so some checks pass and some fail.
HoldAtEvenSums == {pair \in Commits : (pair[1] + pair[2]) % 2 = 0}
\* words: For the model check, the change's tests fail wherever the branch moved once, so a model can hold where a test fails and the other way round.
PassUnlessHeadOne == {pair \in Commits : pair[2] # 1}
\* words: For the model check, the branch holds a model with its cfg and a note, tests alone, or a test with code.
SomeChanges == {{"model", "cfg", "note"}, {"test"}, {"test", "code"}}
\* words: hobkin's own check passes at a commit where the change's models hold and its tests pass.
Good == ModelsHold \cap TestsPass
\* words: Proof work holds only models, cfgs, notes and tests, with at least one model or cfg, or, where the user turned safety work on, one test, so tests alone are proof work only there and code never is.
ProofWork(c, s) == c \subseteq {"model", "cfg", "note", "test"} /\ c \cap (IF s THEN {"model", "cfg", "test"} ELSE {"model", "cfg"}) # {}
\* words: The default branch and the branch start where they are, holding some change, with nothing built, checked, kept or landed, the user's checks setting either way, and safety work on or off, which the lane reads once for each change it takes up.
Init == /\ tip = 0 /\ head = 0 /\ change \in Changes
        /\ made = FALSE /\ madeTip = 0 /\ madeHead = 0 /\ madeChange = {} /\ passed = FALSE
        /\ done = FALSE /\ doneTip = 0 /\ doneHead = 0 /\ doneChange = {}
        /\ kept = {} /\ mode \in {"again", "once"} /\ safety \in BOOLEAN
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:549
\* words: The lane builds the commit that would land from the default branch and the branch as they stand, with what the branch holds, and no check of it has passed yet.
Build == /\ ~done
         /\ made' = TRUE /\ madeTip' = tip /\ madeHead' = head /\ madeChange' = change /\ passed' = FALSE
         /\ UNCHANGED <<tip, head, change, done, doneTip, doneHead, doneChange, kept, mode, safety>>
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:504
\* words: hobkin checks proof work at the built commit itself, its models and then its tests, and the check passes exactly when the models hold and the tests pass there. A pass of the tests it ran is kept for that commit.
Check == /\ made /\ ~done /\ ProofWork(madeChange, safety)
         /\ (mode = "again" \/ <<madeTip, madeHead>> \notin kept)
         /\ passed' = (<<madeTip, madeHead>> \in Good)
         /\ kept' = IF <<madeTip, madeHead>> \in Good THEN kept \cup {<<madeTip, madeHead>>} ELSE kept
         /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, done, doneTip, doneHead, doneChange, mode, safety>>
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:468
\* words: Where the user said a check that passed runs once, or is the host's, the tests of a commit a clean checkout already passed are read and not run again, and only its models are checked.
Read == /\ made /\ ~done /\ ProofWork(madeChange, safety)
        /\ mode = "once" /\ <<madeTip, madeHead>> \in kept
        /\ passed' = (<<madeTip, madeHead>> \in ModelsHold)
        /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, done, doneTip, doneHead, doneChange, kept, mode, safety>>
\* code: packages/hobkin/src/cli/work/controls.mjs:569
\* words: The checked commit lands only while the default branch and the branch are still where it was built from.
Land == /\ made /\ passed /\ ~done
        /\ madeTip = tip /\ madeHead = head
        /\ done' = TRUE /\ doneTip' = madeTip /\ doneHead' = madeHead /\ doneChange' = madeChange
        /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, passed, kept, mode, safety>>
\* code: packages/hobkin/src/cli/work/tree.mjs:420
\* words: Other work lands on the default branch while the lane works.
TipMoves == /\ tip < MaxMoves /\ tip' = tip + 1
            /\ UNCHANGED <<head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, mode, safety>>
\* code: packages/hobkin/src/cli/work/director.mjs:949
\* words: A run commits to the branch while the lane works, and what the branch holds may change with it, code included.
HeadMoves == /\ head < MaxMoves /\ ~done /\ head' = head + 1 /\ change' \in Changes
             /\ UNCHANGED <<tip, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, mode, safety>>
\* code: packages/hobkin/src/cli/work/evidence.mjs:242
\* words: Another clean checkout, such as the code host's checks, passes the tests of the commit as it stands now, and that pass is kept. A clean checkout passes only where the tests really pass.
OtherPass == /\ ~done /\ <<tip, head>> \in TestsPass
             /\ kept' = kept \cup {<<tip, head>>}
             /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, mode, safety>>
\* code: packages/hobkin/src/cli/work/build-settings.mjs:54
\* words: The user says at any time whether a check that passed runs again or is read once it passed.
Switch == /\ ~done
          /\ mode' = IF mode = "again" THEN "once" ELSE "again"
          /\ UNCHANGED <<tip, head, change, made, madeTip, madeHead, madeChange, passed, done, doneTip, doneHead, doneChange, kept, safety>>
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:135
\* words: Once it landed, the lane has nothing more to do with this change.
Rest == done /\ UNCHANGED vars
\* words: The lane builds, checks or reads, and lands, while the default branch, the branch, what is kept and the user's setting may change under it.
Next == Build \/ Check \/ Read \/ Land \/ TipMoves \/ HeadMoves \/ OtherPass \/ Switch \/ Rest
\* words: A pass of the tests is only ever kept for a commit where they pass.
KeptIsTrue == kept \subseteq TestsPass
\* words: A pass is only ever held for a built commit at which the models hold and the tests pass, whether the tests ran or were read.
PassIsOfTheBuilt == passed => (made /\ <<madeTip, madeHead>> \in Good)
\* words: A pass is only ever held for proof work.
PassIsOfProofWork == passed => ProofWork(madeChange, safety)
\* words: What landed is a commit at which the change's models hold and its tests pass.
OnlyChecked == done => <<doneTip, doneHead>> \in Good
\* words: What landed is proof work, tests alone only where safety work is on, and never code.
OnlyProofWork == done => ProofWork(doneChange, safety)
\* words: Nothing lands unchecked or that is not proof work, no pass outlives the commit it was given for, and a test read instead of run passed there.
Safe == KeptIsTrue /\ PassIsOfTheBuilt /\ PassIsOfProofWork /\ OnlyChecked /\ OnlyProofWork
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork
THEOREM PreserveSafety == Safe /\ Next => Safe'
<1>1. Safe /\ Build => Safe' BY DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Build
<1>2. Safe /\ Check => Safe' BY DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Check, Good
<1>3. Safe /\ Read => Safe' BY DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Read, Good
<1>4. Safe /\ Land => Safe' BY DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Land
<1>5. Safe /\ TipMoves => Safe' BY DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, TipMoves
<1>6. Safe /\ HeadMoves => Safe' BY DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, HeadMoves
<1>7. Safe /\ OtherPass => Safe' BY DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, OtherPass
<1>8. Safe /\ Switch => Safe' BY DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Switch
<1>9. Safe /\ Rest => Safe' BY DEF Safe, KeptIsTrue, PassIsOfTheBuilt, PassIsOfProofWork, OnlyChecked, OnlyProofWork, Rest, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9 DEF Next
====
