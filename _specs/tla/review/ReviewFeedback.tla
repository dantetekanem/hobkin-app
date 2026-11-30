---- MODULE ReviewFeedback ----
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/work/unmerged.mjs
\* Draft admission policy; only the disabled survey and conflict priority exist today.
VARIABLES enabled, conflict, eligible, rounds, pending
vars == <<enabled, conflict, eligible, rounds, pending>>
\* words: Start disabled, with no round in progress.
Init == /\ enabled = FALSE /\ conflict = FALSE /\ eligible = FALSE
        /\ rounds = 0 /\ pending = FALSE
\* words: A survey may file only an eligible round, after conflicts clear.
CanFile == enabled /\ ~conflict /\ eligible /\ rounds < 3 /\ ~pending
\* words: The user may enable rounds and observations may change.
Observe == /\ enabled' \in BOOLEAN /\ conflict' \in BOOLEAN
           /\ eligible' \in BOOLEAN /\ UNCHANGED <<rounds, pending>>
\* code: packages/hobkin/src/cli/work/unmerged.mjs:665
\* words: File a round for a single unresolved thread, consuming its current feedback.
File == /\ CanFile /\ rounds' = rounds + 1 /\ pending' = TRUE
        /\ eligible' = FALSE /\ UNCHANGED <<enabled, conflict>>
\* words: Confirmation closes the pending round.
Close == /\ pending /\ pending' = FALSE /\ UNCHANGED <<enabled, conflict, eligible, rounds>>
\* words: The bounded round count remains within the three-round limit.
Bound == rounds \in 0..3
\* words: Filing is forbidden while disabled, conflicted, ineligible, or pending.
Gate == (~enabled \/ conflict \/ ~eligible \/ pending \/ rounds = 3) => ~CanFile
Next == Observe \/ File \/ Close
Spec == Init /\ [][Next]_vars
THEOREM Init => Bound
BY DEF Init, Bound
THEOREM Bound /\ Next => Bound'
BY SMT DEF Bound, Next, Observe, File, Close, CanFile
THEOREM Gate
BY DEF Gate, CanFile
====
