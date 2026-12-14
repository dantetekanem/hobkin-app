---- MODULE IntegrationHostLifecycle ----
\* models: host/src/integration-host.ts, host/src/host.ts
\* words: Follow one accepted integration through successful load or an initially paused install, pause, resume and shutdown.
EXTENDS TLAPS

\* words: Track the part, its registration, its live lifetime and two coverage markers that no guard reads.
VARIABLES stage, registered, alive, history

\* words: Keep the complete state together for stuttering steps.
vars == <<stage, registered, alive, history>>

\* words: The part has not yet been installed or registered.
Init == /\ stage = "loading" /\ registered = FALSE /\ alive = FALSE
        /\ history = {}

\* words: Each field stays in its finite domain.
TypeOK == /\ stage \in {"loading", "active", "paused", "closed"}
          /\ registered \in BOOLEAN /\ alive \in BOOLEAN
          /\ history \subseteq {"paused", "resumed"}

\* code: host/src/integration-host.ts:464
\* words: A successful activation registers and publishes a live contribution.
Load == /\ stage = "loading"
        /\ stage' = "active" /\ registered' = TRUE /\ alive' = TRUE
        /\ UNCHANGED history

\* code: host/src/integration-host.ts:340
\* words: An initially paused part stays installed without a live contribution.
Skip == /\ stage = "loading" /\ stage' = "paused"
        /\ UNCHANGED <<registered, alive, history>>

\* code: host/src/integration-host.ts:390
\* words: Pause detaches the part, unregisters it and aborts its lifetime before waiting for teardown.
Pause == /\ stage = "active"
         /\ stage' = "paused" /\ registered' = FALSE /\ alive' = FALSE
         /\ history' = history \cup {"paused"}

\* code: host/src/integration-host.ts:464
\* words: Successful resume registers a fresh active contribution after the final owner check.
Resume == /\ stage = "paused"
          /\ stage' = "active" /\ registered' = TRUE /\ alive' = TRUE
          /\ history' = history \cup {"resumed"}

\* code: host/src/integration-host.ts:836
\* words: The app closes the integration host, unregisters active contributions and aborts their lifetimes without waiting for close hooks.
Shutdown == /\ stage \in {"active", "paused"}
            /\ stage' = "closed" /\ registered' = FALSE /\ alive' = FALSE
            /\ UNCHANGED history

\* words: Advance by one successful lifecycle transition; factory failures and in-flight hooks are outside this projection.
Next == Load \/ Skip \/ Pause \/ Resume \/ Shutdown

\* words: Start before installation and allow modeled transitions or stuttering.
Spec == Init /\ [][Next]_vars

\* words: A contribution has a registration and a live lifetime exactly while active.
LiveRegistered == registered = alive /\ (registered <=> stage = "active")

\* words: Combine the type bound and registration rule for induction.
Inv == TypeOK /\ LiveRegistered

\* words: The starting state satisfies both invariants.
LEMMA InitOK == Init => Inv
  BY DEF Init, Inv, TypeOK, LiveRegistered

\* words: Every transition and stuttering preserve both invariants.
LEMMA StepOK == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Load
  BY <1>1 DEF Load, Inv, TypeOK, LiveRegistered
<1>2. CASE Skip
  BY <1>2 DEF Skip, Inv, TypeOK, LiveRegistered
<1>3. CASE Pause
  BY <1>3 DEF Pause, Inv, TypeOK, LiveRegistered
<1>4. CASE Resume
  BY <1>4 DEF Resume, Inv, TypeOK, LiveRegistered
<1>5. CASE Shutdown
  BY <1>5 DEF Shutdown, Inv, TypeOK, LiveRegistered
<1>6. CASE UNCHANGED vars
  BY <1>6 DEF vars, Inv, TypeOK, LiveRegistered
<1>7. QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next

\* words: Both invariants hold throughout each modeled lifecycle.
THEOREM AlwaysInv == Spec => []Inv
  BY InitOK, StepOK, PTL DEF Spec
====
