---- MODULE TellRoutes ----
\* models: packages/hobkin/src/cli/hobkins.mjs
\* words: One atomic admission per directed route, independent of peer traffic and old balances.
EXTENDS Naturals, TLAPS
CONSTANTS Routes, Burst, Queue
VARIABLES recent, seen, pending, copies
vars == <<recent, seen, pending, copies>>

\* Project onto any one (origin, trimmed words) fingerprint. k=1 names it;
\* k=0 abstracts other words, assumed fresh on send. Routes are ordered pairs
\* after identity and permission checks. Old queues can contain duplicates.
\* Refusal and restart stutter. Aging and delivery may remove items in any
\* order, overapproximating the timestamp cutoff and FIFO delivery.
Limits == Burst \in Nat /\ Queue \in Nat
Init ==
  /\ Limits
  /\ recent = [r \in Routes |-> 0]
  /\ seen = [r \in Routes |-> 0]
  /\ pending \in [Routes -> 0..Queue]
  /\ copies \in [Routes -> 0..Queue]
  /\ \A r \in Routes : copies[r] <= pending[r]

Room(r) == pending[r] < Queue /\ recent[r] < Burst
Fresh(r) == seen[r] = 0 /\ copies[r] = 0

\* code: packages/hobkin/src/cli/hobkins.mjs:2015
Admit(r,k) ==
  /\ Room(r) /\ (k = 0 \/ Fresh(r))
  /\ recent' = [recent EXCEPT ![r] = @ + 1]
  /\ seen' = [seen EXCEPT ![r] = @ + k]
  /\ pending' = [pending EXCEPT ![r] = @ + 1]
  /\ copies' = [copies EXCEPT ![r] = @ + k]

\* code: packages/hobkin/src/cli/hobkins.mjs:2064
Take(r,k) ==
  /\ k <= copies[r] /\ copies[r] - k < pending[r]
  /\ pending' = [pending EXCEPT ![r] = @ - 1]
  /\ copies' = [copies EXCEPT ![r] = @ - k]
  /\ UNCHANGED <<recent, seen>>

\* code: packages/hobkin/src/cli/hobkins.mjs:262
Age(r,k) ==
  /\ k <= seen[r] /\ seen[r] - k < recent[r]
  /\ recent' = [recent EXCEPT ![r] = @ - 1]
  /\ seen' = [seen EXCEPT ![r] = @ - k]
  /\ UNCHANGED <<pending, copies>>

Next == \E r \in Routes, k \in 0..1 :
          \/ Admit(r,k)
          \/ Take(r,k)
          \/ Age(r,k)
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ recent \in [Routes -> 0..Burst]
  /\ pending \in [Routes -> 0..Queue]
  /\ seen \in [Routes -> 0..1]
  /\ copies \in [Routes -> 0..Queue]
Inv == /\ Limits /\ TypeOK
       /\ \A r \in Routes : seen[r] <= recent[r] /\ copies[r] <= pending[r]

\* Even if another route is full, every locally eligible send is enabled.
Independent == \A r \in Routes :
  (ENABLED Admit(r,1)) <=> (pending[r] < Queue /\ recent[r] < Burst /\ seen[r] = 0 /\ copies[r] = 0)
\* No action can debit a second route, and an admission registers both
\* the fingerprint history and the new pending item in the same step.
Atomic == [] [\E r \in Routes :
  /\ \A s \in Routes \ {r} : UNCHANGED <<recent[s], seen[s], pending[s], copies[s]>>
  /\ (recent'[r] > recent[r] <=> pending'[r] > pending[r])
  /\ (seen'[r] > seen[r] <=> copies'[r] > copies[r])]_vars

THEOREM Safe == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Limits, Init, Inv, TypeOK
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. ASSUME NEW r \in Routes, NEW k \in 0..1, Inv, Admit(r,k) PROVE Inv'
    <3>0. seen[r] + k \in 0..1
      BY <2>1, SMT DEF Inv, TypeOK, Admit, Fresh
    <3>1. recent' \in [Routes -> 0..Burst] /\ seen' \in [Routes -> 0..1]
          /\ \A s \in Routes : seen'[s] <= recent'[s]
      BY <2>1, <3>0, SMT DEF Limits, Inv, TypeOK, Admit, Room
    <3>2. pending' \in [Routes -> 0..Queue] /\ copies' \in [Routes -> 0..Queue]
          /\ \A s \in Routes : copies'[s] <= pending'[s]
      BY <2>1, SMT DEF Limits, Inv, TypeOK, Admit, Room, Fresh
    <3>3. QED BY <2>1, <3>1, <3>2 DEF Inv, TypeOK
  <2>2. ASSUME NEW r \in Routes, NEW k \in 0..1, Inv, Take(r,k) PROVE Inv'
    BY <2>2, SMT DEF Limits, Inv, TypeOK, Take
  <2>3. ASSUME NEW r \in Routes, NEW k \in 0..1, Inv, Age(r,k) PROVE Inv'
    BY <2>3, SMT DEF Limits, Inv, TypeOK, Age
  <2>4. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK
  <2>5. QED BY <2>1, <2>2, <2>3, <2>4 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
