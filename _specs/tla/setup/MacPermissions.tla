---- MODULE MacPermissions ----
\* models: ui/src/features/onboarding/MacPermissions.tsx, ui/src/features/onboarding/mac-permissions.ts
\* words: A trusted foreground press may request only outstanding Mac permissions, one at a time, microphone first and screen last.
EXTENDS TLAPS
VARIABLES phase, eligible, issued, live, released
vars == <<phase, eligible, issued, live, released>>
Kinds == {"mic", "notices", "screen"}
First(s, k) == \/ k = "mic" /\ "mic" \in s
               \/ k = "notices" /\ "notices" \in s /\ "mic" \notin s
               \/ k = "screen" /\ "screen" \in s /\ "notices" \notin s /\ "mic" \notin s

\* The set abstracts native and WebKit observations. Being eligible is not a grant.
Init == /\ phase = "open" /\ eligible = {} /\ issued = {} /\ live = "none" /\ released = FALSE

\* Status reads, including Look again, never authorize requests. A new press can also use the last display.
\* code: ui/src/features/onboarding/mac-permissions.ts:34
Inspect == /\ phase \in {"open", "ready", "done"} /\ phase' = "ready"
           /\ eligible' \in SUBSET Kinds /\ issued' = {} /\ live' = "none" /\ released' = FALSE

\* code: ui/src/features/onboarding/MacPermissions.tsx:67
Press == /\ phase = "ready" /\ live' \in Kinds /\ phase' = "active"
         /\ First(eligible, live') /\ issued' = {live'} /\ UNCHANGED <<eligible, released>>

\* The next request is synchronous with checking the foreground after the previous answer.
\* A denial and a grant both finish a request. A microphone reply closes all returned tracks before proceeding.
\* code: ui/src/features/onboarding/mac-permissions.ts:82
\* code: ui/src/features/onboarding/mac-permissions.ts:92
Advance == /\ phase = "active" /\ live' \in Kinds
           /\ First(eligible \ issued, live') /\ issued' = issued \cup {live'}
           /\ released' = (released \/ live = "mic") /\ UNCHANGED <<phase, eligible>>

\* Stop or unmount invalidates continuation, not an already issued system request.
\* code: ui/src/features/onboarding/MacPermissions.tsx:33
\* code: ui/src/features/onboarding/MacPermissions.tsx:40
Cancel == /\ phase = "active" /\ phase' = "cancelled" /\ UNCHANGED <<eligible, issued, live, released>>

\* Final answer, loss of foreground, notification timeout or late answer. No next request.
\* code: ui/src/features/onboarding/mac-permissions.ts:52
\* code: ui/src/features/onboarding/mac-permissions.ts:97
Finish == /\ phase \in {"active", "cancelled"} /\ phase' = "done" /\ live' = "none"
          /\ released' = (released \/ live = "mic") /\ UNCHANGED <<eligible, issued>>

Next == Inspect \/ Press \/ Advance \/ Cancel \/ Finish
Spec == Init /\ [][Next]_vars

TypeOK == /\ phase \in {"open", "ready", "active", "cancelled", "done"}
          /\ eligible \subseteq Kinds /\ issued \subseteq Kinds /\ released \in BOOLEAN
          /\ live \in Kinds \cup {"none"}
Ordered == /\ issued \subseteq eligible
           /\ (phase \in {"open", "ready"} => issued = {})
           /\ (live # "none" <=> phase \in {"active", "cancelled"})
           /\ (live # "none" => live \in issued)
           /\ (live = "mic" => issued = {"mic"})
           /\ (live = "notices" => "screen" \notin issued)
           /\ ("notices" \in issued => "mic" \notin eligible \ issued)
           /\ ("screen" \in issued => "mic" \notin eligible \ issued /\ "notices" \notin eligible \ issued)
Cleaned == released <=> ("mic" \in issued /\ live # "mic")
Safe == TypeOK /\ Ordered /\ Cleaned

THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, TypeOK, Kinds, Ordered, Cleaned
THEOREM Step == Safe /\ [Next]_vars => Safe'
<1>1. Safe /\ Inspect => Safe' BY SMT DEF Safe, TypeOK, Kinds, Ordered, Cleaned, Inspect
<1>2. Safe /\ Press => Safe' BY SMT DEF Safe, TypeOK, Kinds, Ordered, Cleaned, Press, First
<1>3. Safe /\ Advance => Safe' BY SMT DEF Safe, TypeOK, Kinds, Ordered, Cleaned, Advance, First
<1>4. Safe /\ (Cancel \/ Finish) => Safe' BY SMT DEF Safe, TypeOK, Kinds, Ordered, Cleaned, Cancel, Finish
<1>5. Safe /\ UNCHANGED vars => Safe' BY SMT DEF Safe, TypeOK, Kinds, Ordered, Cleaned, vars
<1>6. QED BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next
THEOREM AlwaysSafe == Spec => []Safe
BY Initial, Step, PTL DEF Spec
THEOREM RequestsNeedPress == Safe /\ Next /\ issued' \ issued # {} => Press \/ (phase = "active" /\ Advance)
BY SMT DEF Safe, TypeOK, Kinds, Ordered, Next, Inspect, Cancel, Finish, Advance
THEOREM LateAnswerOnlyReleases == Safe /\ Next /\ phase = "cancelled" => Finish /\ issued' = issued
BY SMT DEF Next, Inspect, Press, Advance, Cancel, Finish
====
