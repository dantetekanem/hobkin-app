---- MODULE AcpPromptOwnership ----
\* models: host/src/antigravity/prompt-turn.ts, host/src/antigravity/harness.ts
\* words: One steer offered before its predecessor replies. Delivery follows the serialized admission barrier, not just the first response. The successor reply is implicit in Finish; owner errors, repeated steers, and the outer cancel and follow-up loop are outside this model.
EXTENDS TLAPS
VARIABLES owner, admission, finished, released

\* words: Keep the complete state together for stuttering steps.
vars == <<owner, admission, finished, released>>

\* words: Each field stays within its finite domain.
TypeOK == /\ owner \in {"original", "steer"}
          /\ admission \in {"none", "pending", "admitted", "refused"}
          /\ finished \in {"none", "original", "steer"}
          /\ released \in BOOLEAN

\* words: The original prompt owns the open turn before any steer is offered.
Init == /\ owner = "original" /\ admission = "none"
        /\ finished = "none" /\ released = FALSE

\* code: host/src/antigravity/prompt-turn.ts:25
\* words: A steer starts a handoff before the original prompt settles.
Offer == /\ admission = "none" /\ ~released
         /\ admission' = "pending"
         /\ UNCHANGED <<owner, finished, released>>

\* code: host/src/antigravity/prompt-turn.ts:40
\* words: The original reply becomes available to the finish loop.
Release == /\ ~released /\ released' = TRUE
           /\ UNCHANGED <<owner, admission, finished>>

\* code: host/src/antigravity/prompt-turn.ts:27
\* words: The successor is refused without taking ownership.
Reject == /\ admission = "pending" /\ admission' = "refused"
          /\ UNCHANGED <<owner, finished, released>>

\* code: host/src/antigravity/prompt-turn.ts:29
\* words: A successful handoff replaces the owner before its admission settles.
Admit == /\ admission = "pending" /\ released
         /\ owner' = "steer" /\ admission' = "admitted"
         /\ UNCHANGED <<finished, released>>

\* code: host/src/antigravity/prompt-turn.ts:46
\* words: Finish waits for the stable barrier and returns the current owner's response.
Finish == /\ released /\ admission # "pending" /\ finished = "none"
          /\ finished' = owner
          /\ UNCHANGED <<owner, admission, released>>

\* words: One enabled event occurs at a time.
Next == Offer \/ Release \/ Reject \/ Admit \/ Finish

\* words: Start with the original owner and allow the modeled events or stuttering.
Spec == Init /\ [][Next]_vars

\* words: The steer owns the turn exactly when its handoff was admitted.
Owned == (admission = "admitted") <=> (owner = "steer")

\* words: Completion belongs to the settled owner, never an outstanding steer.
Drained == finished # "none" => (released /\ admission # "pending" /\ finished = owner)

\* words: Carry the type bounds and safety properties through every step.
Inv == TypeOK /\ Owned /\ Drained

\* words: The starting state is safe.
LEMMA InitOK == Init => Inv
  BY DEF Init, Inv, TypeOK, Owned, Drained

\* words: Every transition and stuttering preserve the full invariant.
LEMMA StepOK == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Offer
  BY <1>1 DEF Offer, Inv, TypeOK, Owned, Drained
<1>2. CASE Release
  BY <1>2 DEF Release, Inv, TypeOK, Owned, Drained
<1>3. CASE Reject
  BY <1>3 DEF Reject, Inv, TypeOK, Owned, Drained
<1>4. CASE Admit
  BY <1>4 DEF Admit, Inv, TypeOK, Owned, Drained
<1>5. CASE Finish
  BY <1>5 DEF Finish, Inv, TypeOK, Owned, Drained
<1>6. CASE UNCHANGED vars
  BY <1>6 DEF vars, Inv, TypeOK, Owned, Drained
<1>7. QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next

\* words: Induction extends safety to every modeled behavior.
THEOREM AlwaysInv == Spec => []Inv
  BY InitOK, StepOK, PTL DEF Spec
====
