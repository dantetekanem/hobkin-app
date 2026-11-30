---- MODULE ReviewRetrySetting ----
EXTENDS Integers, TLAPS
\* models: packages/hobkin/src/cli/work/yolo-rules.mjs
VARIABLE tries

\* words: The shared retry setting starts at three.
Init == tries = 3

\* code: packages/hobkin/src/cli/work/yolo-rules.mjs:122
\* words: A valid global setting replaces the retry limit.
Save(n) == /\ n \in 1..10
           /\ tries' = n

\* code: packages/hobkin/src/cli/work/yolo-rules.mjs:187
\* words: A rejected global value leaves the setting unchanged.
Reject(n) == /\ n \notin 1..10
             /\ UNCHANGED tries

\* code: packages/hobkin/src/cli/work/yolo-rules.mjs:196
\* words: A project cannot override this shared setting.
RejectProject == UNCHANGED tries

\* words: The finite domain includes every integer value and both invalid neighbors.
Next == (\E n \in 0..11 : Save(n) \/ Reject(n)) \/ RejectProject

\* words: The persisted retry limit is always within the supported range.
Range == tries \in 1..10

THEOREM InitialRange == Init => Range
BY SMT DEF Init, Range

THEOREM PreservedRange == Range /\ Next => Range'
BY SMT DEF Range, Next, Save, Reject, RejectProject
====
