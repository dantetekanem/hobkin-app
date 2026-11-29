---- MODULE CanvasDrawings ----
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/canvas.mjs
CONSTANT Owners
VARIABLES kind, opened, revision
vars == <<kind, opened, revision>>
\* words: Every owner begins with an independent blank canvas.
Init == /\ kind = [o \in Owners |-> "blank"]
        /\ opened = [o \in Owners |-> FALSE]
        /\ revision = [o \in Owners |-> 0]
\* code: packages/hobkin/src/cli/canvas.mjs:112
\* words: A validated drawing replaces the owner's content and increments its revision.
Draw(o) == /\ revision[o] < 2
           /\ kind' = [p \in Owners |-> IF p = o THEN "drawing" ELSE kind[p]]
           /\ opened' = [p \in Owners |-> IF p = o THEN TRUE ELSE opened[p]]
           /\ revision' = [p \in Owners |-> IF p = o THEN revision[p] + 1 ELSE revision[p]]
\* code: packages/hobkin/src/cli/canvas.mjs:98
\* words: A validated address replaces the owner's displayed content.
Show(o) == /\ revision[o] < 2
           /\ kind' = [p \in Owners |-> IF p = o THEN "page" ELSE kind[p]]
           /\ opened' = [p \in Owners |-> IF p = o THEN TRUE ELSE opened[p]]
           /\ revision' = [p \in Owners |-> IF p = o THEN revision[p] + 1 ELSE revision[p]]
\* code: packages/hobkin/src/cli/canvas.mjs:131
\* words: Closing preserves the content and revision.
Close(o) == /\ opened[o]
            /\ opened' = [p \in Owners |-> IF p = o THEN FALSE ELSE opened[p]]
            /\ UNCHANGED <<kind, revision>>
\* code: packages/hobkin/src/cli/canvas.mjs:112
\* words: Rejected input does not change canvas state.
Reject == UNCHANGED vars
\* words: Operations are serialized; revisions are bounded for exploration.
Next == Reject \/ \E o \in Owners : Draw(o) \/ Show(o) \/ Close(o)
\* words: A blank canvas cannot be open.
Safe == \A o \in Owners : opened[o] => kind[o] # "blank"
\* words: Initially no blank canvas is open.
THEOREM InitSafe == Init => Safe
BY SMT DEF Init, Safe
\* words: Every modeled operation preserves the display invariant.
THEOREM StepSafe == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Draw, Show, Close, Reject, vars
\* words: A draw changes no other owner's displayed state.
THEOREM DrawIsolation == \A o \in Owners : Draw(o) =>
    \A p \in Owners \ {o} : kind'[p] = kind[p] /\ opened'[p] = opened[p] /\ revision'[p] = revision[p]
BY SMT DEF Draw
====
