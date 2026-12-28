---- MODULE QAHandoff ----
\* models: scripts/package/qa.ts, scripts/package/qa-vm.ts, scripts/package/TestMac.swift
\* words: Local packages have separate media but compete for one test guest.
CONSTANT Runs
VARIABLES verified, media, owners, finished
vars == <<verified, media, owners, finished>>

Init == verified = {} /\ media = {} /\ owners = {} /\ finished = {}

\* code: scripts/package/qa.ts:74
\* words: Record a matching archived revision and a verified app inside the DMG.
Verify ==
    \E r \in Runs \ verified :
        /\ verified' = verified \cup {r}
        /\ UNCHANGED <<media, owners, finished>>

\* code: scripts/package/qa-vm.ts:39
\* words: Only a matching copy is turned into private read-only installer media.
Prepare ==
    \E r \in verified \ media :
        /\ media' = media \cup {r}
        /\ UNCHANGED <<verified, owners, finished>>

\* code: scripts/package/TestMac.swift:22
\* words: A viewer must exclusively lock the test machine before creating its devices.
Acquire ==
    /\ owners = {}
    /\ \E r \in media \ finished : owners' = {r}
    /\ UNCHANGED <<verified, media, finished>>

\* code: scripts/package/TestMac.swift:158
\* words: Viewer exit releases the lock. Requesting shutdown alone does not release it.
Exit ==
    /\ owners # {}
    /\ finished' = finished \cup owners
    /\ owners' = {}
    /\ UNCHANGED <<verified, media>>

\* Rejected steps stutter. A run that finished cannot acquire the guest again in this invocation.
Next == Verify \/ Prepare \/ Acquire \/ Exit
Safe == /\ verified \subseteq Runs /\ media \subseteq verified
        /\ owners \subseteq media /\ finished \subseteq media
        /\ owners \cap finished = {}
        /\ \A x, y \in owners : x = y

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe

THEOREM StepSafety == Safe /\ Next => Safe'
<1>1. Safe /\ Verify => Safe' BY DEF Safe, Verify
<1>2. Safe /\ Prepare => Safe' BY DEF Safe, Prepare
<1>3. Safe /\ Acquire => Safe' BY DEF Safe, Acquire
<1>4. Safe /\ Exit => Safe' BY DEF Safe, Exit
<1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Next
====
