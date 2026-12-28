---- MODULE HexInstall ----
\* models: host/src/host.ts host/src/voice/install-hex.ts host/src/voice/hex.ts
\* words: Checking local dictation never downloads anything. Only an Install press starts or retries Hex.
EXTENDS TLAPS
\* Each host starts without consent, even after a failure or an upgrade. Origin records the last explicit press.
\* kept is the set of verified parts reused or published by an install, not the contents of the user's profile.
VARIABLES enabled, phase, origin, probing, joined, verified, kept, closing
vars == <<enabled, phase, origin, probing, joined, verified, kept, closing>>
Parts == {"app", "speech", "vad"}
Places == {"setup", "settings"}
Init == /\ enabled \in BOOLEAN /\ phase = "unchecked" /\ origin = "none"
        /\ probing = FALSE /\ joined = FALSE /\ closing = FALSE
        /\ verified = {} /\ kept = {}

\* words: Opening a panel or rechecking reads only existing files.
\* code: host/src/voice/install-hex.ts:127
Inspect == /\ enabled /\ ~closing /\ phase # "installing" /\ probing' = TRUE
           /\ UNCHANGED <<enabled, phase, origin, joined, verified, kept, closing>>
\* words: A stale probe cannot override an install. Incomplete files alone are not consent.
\* code: host/src/voice/install-hex.ts:131
Observed == /\ probing /\ ~closing /\ probing' = FALSE
            /\ phase' \in {"ready", IF phase = "failed" THEN "failed" ELSE "missing"}
            /\ verified' = IF phase' = "ready" THEN Parts ELSE kept
            /\ UNCHANGED <<enabled, origin, joined, kept, closing>>
\* words: Only the window may dispatch an explicit press. Skipping or leaving the panel does not dispatch.
\* code: host/src/host.ts:1752
Press == /\ enabled /\ ~closing /\ phase \in {"missing", "failed"}
         /\ origin' \in Places /\ phase' = "installing" /\ probing' = FALSE /\ joined' = FALSE
         /\ UNCHANGED <<enabled, verified, kept, closing>>
\* words: A second press joins one job, even from another window.
\* code: host/src/voice/install-hex.ts:142
Join == /\ phase = "installing" /\ ~closing /\ joined' = TRUE
        /\ UNCHANGED <<enabled, phase, origin, probing, verified, kept, closing>>
\* code: host/src/voice/hex.ts:65
Check == /\ phase = "installing" /\ ~closing
         /\ \E part \in Parts : verified' = verified \cup {part}
         /\ UNCHANGED <<enabled, phase, origin, probing, joined, kept, closing>>
\* code: host/src/voice/install-hex.ts:88
Keep == /\ phase = "installing" /\ \E part \in verified : kept' = kept \cup {part}
        /\ UNCHANGED <<enabled, phase, origin, probing, joined, verified, closing>>
\* words: Retry requires a fresh press. Partial downloads cannot be mistaken for usable files.
\* code: host/src/voice/install-hex.ts:149
Fail == /\ phase = "installing" /\ ~closing /\ phase' = "failed" /\ verified' = kept
        /\ UNCHANGED <<enabled, origin, probing, joined, kept, closing>>
\* words: The installer verifies the assembled files once more before reporting ready.
\* code: host/src/voice/install-hex.ts:90
Finish == /\ phase = "installing" /\ kept = Parts /\ verified = Parts /\ ~closing /\ phase' = "ready"
          /\ UNCHANGED <<enabled, origin, probing, joined, verified, kept, closing>>
\* words: Closing cancels any probe and aborts downloads. No new work may start.
\* code: host/src/voice/install-hex.ts:155
Close == /\ closing' = TRUE /\ probing' = FALSE
         /\ UNCHANGED <<enabled, phase, origin, joined, verified, kept>>
Next == Inspect \/ Observed \/ Press \/ Join \/ Check \/ Keep \/ Fail \/ Finish \/ Close
Spec == Init /\ [][Next]_vars
Safe == /\ (phase # "unchecked" => enabled)
        /\ (probing => enabled /\ ~closing /\ phase # "installing")
        /\ (phase = "ready" => verified = Parts)
        /\ (phase \in {"installing", "failed"} \/ kept # {} \/ joined => origin \in Places)
        /\ (origin \in Places => enabled)
        /\ kept \subseteq verified /\ verified \subseteq Parts
\* A read cannot start, join or complete a download. No retry may begin as a side effect of checking.
OnlyOnPress == [][(phase # "installing" /\ phase' = "installing") => Press]_vars
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, Places
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Inspect, Observed, Press, Join, Check, Keep, Fail, Finish, Close, Places, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
THEOREM Authorized == Safe /\ [Next]_vars => [(phase # "installing" /\ phase' = "installing") => Press]_vars
BY SMT DEF Safe, Next, Inspect, Observed, Join, Check, Keep, Fail, Finish, Close, vars
THEOREM Consent == Spec => OnlyOnPress
BY Preserved, Authorized, PTL DEF Spec, OnlyOnPress
====
