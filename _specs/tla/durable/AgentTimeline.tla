---- MODULE AgentTimeline ----
\* models: ui/src/features/hobkins/use-integration-activity.ts
\* models: ui/src/integration/agent-activity.ts
\* words: A private timeline answer belongs to the visible agent and cannot replace a newer read after a switch or a reconnect.
EXTENDS Naturals, TLAPS

\* One integration, two possible scopes (home, agent, active bundled and reviewed source set).
\* Each activation of the React effect has a fresh closure, represented by an
\* increasing generation. Retain one arbitrary earlier in-flight request.
\* 'shown' is visible text, not the state object kept behind the scope check.
VARIABLES scope, gen, request, origin, shown, stamp, late, refused
vars == <<scope, gen, request, origin, shown, stamp, late, refused>>
Scopes == {"alpha", "beta"}
TypeOK == /\ scope \in Scopes \cup {"off"} /\ gen \in Nat
          /\ request \in Nat /\ origin \in Scopes \cup {"off"}
          /\ shown \in Scopes \cup {"off"} /\ stamp \in Nat
          /\ late \in BOOLEAN /\ refused \in BOOLEAN
Bound == gen <= 4
Private == /\ (shown # "off" => shown = scope /\ stamp > 0)
           /\ (shown = "off" => stamp = 0)
           /\ stamp <= gen /\ request <= gen
           /\ (request > 0 /\ request = gen => origin = scope /\ scope # "off")
Inv == TypeOK /\ Private

Init == /\ scope = "off" /\ gen = 0 /\ request = 0 /\ origin = "off"
        /\ shown = "off" /\ stamp = 0 /\ late = FALSE /\ refused = FALSE

\* code: ui/src/features/hobkins/use-integration-activity.ts:15
Open == /\ scope' \in Scopes /\ scope' # scope /\ gen' = gen + 1
        /\ shown' = "off" /\ stamp' = 0
        /\ UNCHANGED <<request, origin, late, refused>>
\* code: ui/src/features/hobkins/use-integration-activity.ts:16
Revise == /\ scope # "off" /\ gen' = gen + 1
          /\ UNCHANGED <<scope, request, origin, shown, stamp, late, refused>>
\* code: ui/src/features/hobkins/use-integration-activity.ts:19
Read == /\ scope # "off" /\ request # gen
        /\ origin' = scope /\ request' = gen
        /\ UNCHANGED <<scope, gen, shown, stamp, late, refused>>
\* code: ui/src/features/hobkins/use-integration-activity.ts:27
Receive == /\ request > 0 /\ request = gen
           /\ shown' = origin /\ stamp' = request /\ request' = 0
           /\ UNCHANGED <<scope, gen, origin, late, refused>>
\* code: ui/src/integration/agent-activity.ts:31
Reject == /\ request > 0 /\ request = gen
          /\ shown' = "off" /\ stamp' = 0 /\ request' = 0 /\ refused' = TRUE
          /\ UNCHANGED <<scope, gen, origin, late>>
\* code: ui/src/features/hobkins/use-integration-activity.ts:29
Discard == /\ request > 0 /\ request # gen /\ late' = TRUE /\ request' = 0
           /\ UNCHANGED <<scope, gen, origin, shown, stamp, refused>>
\* code: ui/src/features/hobkins/use-integration-activity.ts:31
Close == /\ scope # "off" /\ scope' = "off" /\ gen' = gen + 1
         /\ shown' = "off" /\ stamp' = 0
         /\ UNCHANGED <<request, origin, late, refused>>

Next == Open \/ Revise \/ Read \/ Receive \/ Reject \/ Discard \/ Close
Spec == Init /\ [][Next]_vars
THEOREM Safe == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Init, Inv, Private, TypeOK, Scopes
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Open => Inv' BY SMT DEF Open, Inv, Private, TypeOK, Scopes
  <2>2. Inv /\ Revise => Inv' BY SMT DEF Revise, Inv, Private, TypeOK, Scopes
  <2>3. Inv /\ Read => Inv' BY SMT DEF Read, Inv, Private, TypeOK, Scopes
  <2>4. Inv /\ Receive => Inv' BY SMT DEF Receive, Inv, Private, TypeOK, Scopes
  <2>5. Inv /\ Reject => Inv' BY SMT DEF Reject, Inv, Private, TypeOK, Scopes
  <2>6. Inv /\ Discard => Inv' BY SMT DEF Discard, Inv, Private, TypeOK, Scopes
  <2>7. Inv /\ Close => Inv' BY SMT DEF Close, Inv, Private, TypeOK, Scopes
  <2>8. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, Private, TypeOK
  <2>9. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
