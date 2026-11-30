------------------------- MODULE WorkSnapshotChip -------------------------
\* models: ui/src/lib/host/state.ts, integrations/github/window/issue-work.ts
VARIABLES known, event, place, target, warns
\* words: The same accepted host snapshot feeds the Work slice and issue chip.
vars == <<known, event, place, target, warns>>
\* words: Reuse the host slice projection.
Host == INSTANCE WorkSnapshot
\* words: Reuse the issue chip projection.
Chip == INSTANCE WorkIssueChip
\* words: Initially neither view has a snapshot or a target.
Init == Host!Init /\ Chip!Init
\* code: ui/src/lib/host/state.ts:152
\* code: integrations/github/window/issue-work.ts:24
\* words: Supplied Work data can show any place; the chip observes that place.
Supply == Host!Supply /\ Chip!Observe
\* code: ui/src/lib/host/state.ts:152
\* words: Omitting the Work slice keeps the previous place and chip unchanged.
Omit == Host!Omit /\ UNCHANGED <<place, target, warns>>
\* words: The chip has nowhere to go when the Work slice is absent.
Clear == /\ place' = "absent" /\ target' = FALSE /\ warns' = FALSE
\* code: ui/src/lib/host/state.ts:152
\* words: Explicit removal clears both projections.
Remove == Host!Remove /\ Clear
\* code: ui/src/lib/host/state.ts:152
\* words: A reset without Work clears both projections.
Reset == Host!Reset /\ Clear
\* words: Neither snapshot nor chip is changed except by observation.
Next == Supply \/ Omit \/ Remove \/ Reset
\* words: No absent Work slice leaves a stale navigation target or warning.
Joint == /\ Host!Safe /\ Chip!Safe
         /\ (~known => (place = "absent" /\ ~target /\ ~warns))
\* words: Begin empty and observe accepted frames.
Spec == Init /\ [][Next]_vars
THEOREM InitialJoint == Init => Joint
BY DEF Init, Joint, Host!Init, Chip!Init, Host!Safe, Chip!Safe
THEOREM StepJoint == Joint /\ [Next]_vars => Joint'
BY DEF Joint, Next, vars, Supply, Omit, Remove, Reset, Clear,
       Host!Safe, Host!Supply, Host!Omit, Host!Remove, Host!Reset,
       Chip!Safe, Chip!Observe, Chip!Places, Chip!Links, Chip!Warns
=============================================================================
