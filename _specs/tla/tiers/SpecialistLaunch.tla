--------------------------- MODULE SpecialistLaunch ---------------------------
\* models: packages/hobkin/src/cli/agent-choices/specialist-settings.mjs, packages/hobkin/src/cli/agent-choices/tier-lists.mjs, host/src/remote/launch.ts, host/src/tiers.ts
\* words: The phone may start the preferred model and effort it saw, never a replacement saved since. Four-tier routing remains intact.
EXTENDS TLAPS

\* One specialty; a binding includes its role, route, effort and display identity.
\* The opaque offer key represents exact equality, not secret authorization.
CONSTANTS Bindings, None
ASSUME None \notin Bindings
VARIABLES original, tiers, team, enabled, supported, seen, started, refused
vars == <<original, tiers, team, enabled, supported, seen, started, refused>>
TypeOK == /\ original \in Bindings /\ tiers \in Bindings /\ team \in Bindings
          /\ enabled \in BOOLEAN /\ supported \in BOOLEAN /\ refused \in BOOLEAN
          /\ seen \in Bindings \cup {None} /\ started \in Bindings \cup {None}
Pinned == /\ tiers = original
          /\ (started # None => started = seen /\ ~refused)
          /\ (refused => seen # None)
Inv == TypeOK /\ Pinned
Init == /\ original \in Bindings /\ tiers = original /\ team \in Bindings
        /\ enabled = FALSE /\ supported = FALSE /\ refused = FALSE
        /\ seen = None /\ started = None

\* code: host/src/tiers.ts:20
\* words: A new or older delegation extension becomes the one selected for this home.
Package == /\ supported' = ~supported
           /\ UNCHANGED <<original, tiers, team, enabled, seen, started, refused>>
\* code: packages/hobkin/src/cli/agent-choices/tier-lists.mjs:77
\* words: A validated Apply replaces the specialty route, not the previous four tiers or an existing launch.
Save(b) == /\ supported /\ enabled' = TRUE /\ team' = b
           /\ UNCHANGED <<original, tiers, supported, seen, started, refused>>
\* code: packages/hobkin/src/cli/agent-choices/specialist-settings.mjs:57
\* words: Switching to Tiers remains possible even after a downgrade.
Disable == /\ enabled /\ enabled' = FALSE
           /\ UNCHANGED <<original, tiers, team, supported, seen, started, refused>>
\* code: host/src/remote/launch.ts:71
Offer == /\ supported /\ enabled /\ seen = None /\ seen' = team
         /\ UNCHANGED <<original, tiers, team, enabled, supported, started, refused>>
Pending == seen # None /\ started = None /\ ~refused
Current == supported /\ enabled /\ seen = team
\* code: host/src/remote/launch.ts:110
Admit == /\ Pending /\ Current /\ started' = team
         /\ UNCHANGED <<original, tiers, team, enabled, supported, seen, refused>>
\* code: host/src/remote/launch.ts:109
Refuse == /\ Pending /\ ~Current /\ refused' = TRUE
          /\ UNCHANGED <<original, tiers, team, enabled, supported, seen, started>>
Next == Package \/ (\E b \in Bindings : Save(b)) \/ Disable \/ Offer \/ Admit \/ Refuse
Spec == Init /\ [][Next]_vars
Frozen == [][started # None => started' = started]_vars

THEOREM InitiallySafe == Init => Inv
BY DEF Init, Inv, TypeOK, Pinned

THEOREM StepSafe == Inv /\ [Next]_vars => Inv'
<1>1. ASSUME Inv, [Next]_vars PROVE Inv'
  <2>1. CASE Package
    BY <1>1, <2>1 DEF Package, Inv, TypeOK, Pinned
  <2>2. CASE \E b \in Bindings : Save(b)
    BY <1>1, <2>2 DEF Save, Inv, TypeOK, Pinned
  <2>3. CASE Disable
    BY <1>1, <2>3 DEF Disable, Inv, TypeOK, Pinned
  <2>4. CASE Offer
    BY <1>1, <2>4 DEF Offer, Inv, TypeOK, Pinned
  <2>5. CASE Admit
    BY <1>1, <2>5 DEF Admit, Pending, Current, Inv, TypeOK, Pinned
  <2>6. CASE Refuse
    BY <1>1, <2>6 DEF Refuse, Pending, Inv, TypeOK, Pinned
  <2>7. CASE UNCHANGED vars
    BY <1>1, <2>7 DEF vars, Inv, TypeOK, Pinned
  <2>8. QED BY <1>1, <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7 DEF Next
<1>2. QED BY <1>1

THEOREM Spec => []Inv
BY InitiallySafe, StepSafe, PTL DEF Spec

THEOREM AlreadyLaunched == started # None /\ Next => started' = started
BY DEF Next, Package, Save, Disable, Offer, Admit, Refuse, Pending
===============================================================================
