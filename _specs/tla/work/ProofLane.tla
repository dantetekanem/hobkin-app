---- MODULE ProofLane ----
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/work/proof-lane.mjs, packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/tree.mjs
CONSTANTS MaxMoves, Good
VARIABLES tip, head, made, madeTip, madeHead, passed, done, doneTip, doneHead
vars == <<tip, head, made, madeTip, madeHead, passed, done, doneTip, doneHead>>
\* words: For the model check, the change's models hold at every other commit, so some checks pass and some fail.
GoodAtEvenSums == {pair \in (0..MaxMoves) \X (0..MaxMoves) : (pair[1] + pair[2]) % 2 = 0}
\* words: The default branch and the branch start where they are, with nothing built, checked or landed.
Init == /\ tip = 0 /\ head = 0
        /\ made = FALSE /\ madeTip = 0 /\ madeHead = 0 /\ passed = FALSE
        /\ done = FALSE /\ doneTip = 0 /\ doneHead = 0
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:413
\* words: The lane builds the commit that would land from the default branch and the branch as they stand, and no check of it has passed yet.
Build == /\ ~done
         /\ made' = TRUE /\ madeTip' = tip /\ madeHead' = head /\ passed' = FALSE
         /\ UNCHANGED <<tip, head, done, doneTip, doneHead>>
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:423
\* words: hobkin's own check of the built commit passes exactly when the change's models hold there.
Check == /\ made /\ ~done
         /\ passed' = (<<madeTip, madeHead>> \in Good)
         /\ UNCHANGED <<tip, head, made, madeTip, madeHead, done, doneTip, doneHead>>
\* code: packages/hobkin/src/cli/work/controls.mjs:566
\* words: The checked commit lands only while the default branch and the branch are still where it was built from.
Land == /\ made /\ passed /\ ~done
        /\ madeTip = tip /\ madeHead = head
        /\ done' = TRUE /\ doneTip' = madeTip /\ doneHead' = madeHead
        /\ UNCHANGED <<tip, head, made, madeTip, madeHead, passed>>
\* code: packages/hobkin/src/cli/work/tree.mjs:385
\* words: Other work lands on the default branch while the lane works.
TipMoves == /\ tip < MaxMoves /\ tip' = tip + 1
            /\ UNCHANGED <<head, made, madeTip, madeHead, passed, done, doneTip, doneHead>>
\* code: packages/hobkin/src/cli/work/director.mjs:894
\* words: A run commits to the branch while the lane works.
HeadMoves == /\ head < MaxMoves /\ ~done /\ head' = head + 1
             /\ UNCHANGED <<tip, made, madeTip, madeHead, passed, done, doneTip, doneHead>>
\* code: packages/hobkin/src/cli/work/proof-lane.mjs:428
\* words: Once it landed, the lane has nothing more to do with this change.
Rest == done /\ UNCHANGED vars
\* words: The lane builds, checks and lands while the default branch and the branch may move under it.
Next == Build \/ Check \/ Land \/ TipMoves \/ HeadMoves \/ Rest
\* words: A pass is only ever held for a built commit at which the models hold.
PassIsOfTheBuilt == passed => (made /\ <<madeTip, madeHead>> \in Good)
\* words: What landed is a commit at which the change's models hold.
OnlyChecked == done => <<doneTip, doneHead>> \in Good
\* words: Nothing lands unchecked, and no pass outlives the commit it was given for.
Safe == PassIsOfTheBuilt /\ OnlyChecked
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, PassIsOfTheBuilt, OnlyChecked
THEOREM PreserveSafety == Safe /\ Next => Safe'
<1>1. Safe /\ Build => Safe' BY DEF Safe, PassIsOfTheBuilt, OnlyChecked, Build
<1>2. Safe /\ Check => Safe' BY DEF Safe, PassIsOfTheBuilt, OnlyChecked, Check
<1>3. Safe /\ Land => Safe' BY DEF Safe, PassIsOfTheBuilt, OnlyChecked, Land
<1>4. Safe /\ TipMoves => Safe' BY DEF Safe, PassIsOfTheBuilt, OnlyChecked, TipMoves
<1>5. Safe /\ HeadMoves => Safe' BY DEF Safe, PassIsOfTheBuilt, OnlyChecked, HeadMoves
<1>6. Safe /\ Rest => Safe' BY DEF Safe, PassIsOfTheBuilt, OnlyChecked, Rest, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next
====
