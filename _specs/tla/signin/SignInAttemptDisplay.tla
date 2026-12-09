---- MODULE SignInAttemptDisplay ----
\* models: host/src/signin.ts
\* words: Two successive sign-ins share one slot through catalog settlement.
EXTENDS Naturals, TLAPS
VARIABLES generation, phase, display, failed
vars == <<generation, phase, display, failed>>

\* words: At most two attempts run, each in one of three phases.
TypeOK == /\ generation \in 0..2
          /\ phase \in {"idle", "interactive", "refreshing"}
          /\ display \in {"signed-out", "signing-in", "signed-in"}
          /\ failed \in BOOLEAN

\* words: An active sign-in always remains visible.
ActiveAttemptVisible == phase # "idle" => display = "signing-in"

\* words: No sign-in has started yet.
Init == /\ generation = 0 /\ phase = "idle"
        /\ display = "signed-out" /\ failed = FALSE

\* code: host/src/signin.ts:180
\* words: A new attempt may claim the display only when no attempt owns it.
Start == /\ phase = "idle" /\ generation < 2
         /\ generation' = generation + 1 /\ phase' = "interactive"
         /\ display' = "signing-in" /\ UNCHANGED failed

\* code: host/src/signin.ts:213
\* words: Provider completion retains ownership while the catalog refresh runs.
Finish == /\ phase = "interactive" /\ phase' = "refreshing"
          /\ UNCHANGED <<generation, display, failed>>

\* code: host/src/signin.ts:236
\* words: Either catalog result releases the slot and renders the available model state.
Settle == /\ phase = "refreshing" /\ phase' = "idle"
          /\ display' \in {"signed-in", "signed-out"}
          /\ UNCHANGED generation

\* code: host/src/signin.ts:233
\* words: A successful refresh settles before a second attempt can start.
RefreshSucceeded == Settle /\ UNCHANGED failed

\* code: host/src/signin.ts:233
\* words: A failed refresh also settles before another attempt can start; record it in history.
RefreshFailed == Settle /\ failed' = TRUE

\* words: Explore both catalog results without allowing a start during refresh.
Next == Start \/ Finish \/ RefreshSucceeded \/ RefreshFailed
\* words: Check all runs within the two-attempt bound.
Spec == Init /\ [][Next]_vars

THEOREM DisplaySafety == Spec => []ActiveAttemptVisible
<1>1. Init => ActiveAttemptVisible BY DEF Init, ActiveAttemptVisible
<1>2. ActiveAttemptVisible /\ [Next]_vars => ActiveAttemptVisible'
  BY DEF Next, Start, Finish, RefreshSucceeded, RefreshFailed, Settle, ActiveAttemptVisible, vars
<1>3. QED BY PTL, <1>1, <1>2 DEF Spec
====
