---- MODULE HexInstall ----
EXTENDS TLAPS
\* models: host/src/host.ts host/src/voice/install-hex.ts host/src/voice/hex.ts
\* words: One Mac, one background installer. A part stands for the signed app or one pinned model.
\* A committed part may survive a failed install. The user profile is never a destination.
VARIABLES enabled, phase, joined, verified, kept, closing
vars == <<enabled, phase, joined, verified, kept, closing>>
Parts == {"app", "speech", "vad"}
Init == /\ enabled \in BOOLEAN /\ phase = "idle" /\ joined = FALSE
        /\ verified = {} /\ kept = {} /\ closing = FALSE

\* words: Only a live packaged Mac starts setup or retries it.
\* code: host/src/host.ts:3478
Start == /\ enabled /\ ~closing /\ phase \in {"idle", "failed"}
         /\ phase' = "running" /\ joined' = FALSE
         /\ UNCHANGED <<enabled, verified, kept, closing>>
\* words: Repeated requests join the existing job.
\* code: host/src/voice/install-hex.ts:111
Join == /\ phase = "running" /\ ~closing /\ joined' = TRUE
        /\ UNCHANGED <<enabled, phase, verified, kept, closing>>
\* words: Validate existing or newly staged bytes before they may be used.
\* code: host/src/voice/hex.ts:65
Check == /\ phase = "running" /\ ~closing
         /\ \E part \in Parts : verified' = verified \cup {part}
         /\ UNCHANGED <<enabled, phase, joined, kept, closing>>
\* words: Accept only a verified part. Existing copies are read, never overwritten.
\* code: host/src/voice/install-hex.ts:87
Keep == /\ phase = "running" /\ \E part \in verified : kept' = kept \cup {part}
        /\ UNCHANGED <<enabled, phase, joined, verified, closing>>
\* words: A failure cancels the current attempt, not the rest of setup.
\* code: host/src/voice/install-hex.ts:116
Fail == /\ phase = "running" /\ phase' = "failed" /\ verified' = kept
        /\ UNCHANGED <<enabled, joined, kept, closing>>
\* code: host/src/voice/install-hex.ts:115
Finish == /\ phase = "running" /\ kept = Parts /\ ~closing /\ phase' = "ready"
          /\ UNCHANGED <<enabled, joined, verified, kept, closing>>
\* words: Shutdown disallows restarts; a publication already in flight can finish cleanup.
\* code: host/src/voice/install-hex.ts:122
Close == /\ closing' = TRUE /\ UNCHANGED <<enabled, phase, joined, verified, kept>>
Next == Start \/ Join \/ Check \/ Keep \/ Fail \/ Finish \/ Close
Spec == Init /\ [][Next]_vars
Safe == /\ (phase # "idle" => enabled)
        /\ (phase = "ready" => kept = Parts)
        /\ kept \subseteq verified /\ verified \subseteq Parts
        /\ (~enabled => kept = {})
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Start, Join, Check, Keep, Fail, Finish, Close, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
