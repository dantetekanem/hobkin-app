---- MODULE PhoneConference ----
\* models: host/src/remote/phone.ts
\* models: host/src/integration-host.ts
\* models: integrations/conference-room/phone.ts
\* words: Only the current, public version of a room can enter a new patch for an authorized phone.
EXTENDS Naturals, TLAPS
\* One room. A positive version identifies one committed revision plus its
\* latest summary. Zero means absent. A cached projection is cleared on a
\* journal or digest change. 'ballot' stands for one vote in a tool room.
\* RemoteListSync covers the transport of patches already made. Contents of
\* the public text, size bounds and redaction are checked in tests, not here.
VARIABLES enabled, granted, version, counted, cached, ballot, read, sent
vars == <<enabled, granted, version, counted, cached, ballot, read, sent>>
TypeOK == /\ enabled \in BOOLEAN /\ granted \in BOOLEAN /\ counted \in BOOLEAN
          /\ version \in Nat /\ cached \in Nat /\ ballot \in BOOLEAN /\ read \in Nat /\ sent \in BOOLEAN
Current == /\ cached # 0 => enabled /\ cached = version
           /\ ballot => cached # 0 /\ counted
Inv == TypeOK /\ Current
Init == /\ enabled = FALSE /\ granted = FALSE /\ version = 1 /\ counted = FALSE
        /\ cached = 0 /\ ballot = FALSE /\ read = 0 /\ sent = FALSE

\* code: host/src/remote/phone.ts:46
\* words: An agents_read lease begins, or ends. The integration can keep its public cache.
Lease == /\ granted' = ~granted
         /\ UNCHANGED <<enabled, version, counted, cached, ballot, read, sent>>
Clear == cached' = 0 /\ ballot' = FALSE
\* code: host/src/integration-host.ts:474
\* words: A new instance replays history, never a previous instance's cached detail.
Switch == /\ enabled' = ~enabled /\ Clear
          /\ UNCHANGED <<granted, version, counted, read, sent>>
\* code: integrations/conference-room/coordinator.ts:426
\* words: A journal commit or new digest. The vote may be counted with the commit.
Change == /\ enabled /\ version # 0 /\ version' = version + 1 /\ Clear
          /\ counted' \in {counted, TRUE}
          /\ UNCHANGED <<enabled, granted, read, sent>>
\* code: integrations/conference-room/coordinator.ts:485
Remove == /\ enabled /\ version # 0 /\ version' = 0 /\ Clear
          /\ UNCHANGED <<enabled, granted, counted, read, sent>>
\* code: integrations/conference-room/phone.ts:85
\* words: A cache miss projects the selected room. A hit reuses the projection.
Project == /\ enabled /\ granted /\ version # 0
           /\ cached' = IF cached = 0 THEN version ELSE cached
           /\ ballot' = IF cached = 0 THEN counted ELSE ballot
           /\ read' = cached' /\ sent' = ~sent
           /\ UNCHANGED <<enabled, granted, version, counted>>
\* code: integrations/conference-room/phone.ts:100
\* words: A different room takes this one's slot in the detail cache.
Evict == /\ cached # 0 /\ Clear
         /\ UNCHANGED <<enabled, granted, version, counted, read, sent>>
Next == Lease \/ Switch \/ Change \/ Remove \/ Project \/ Evict
Spec == Init /\ [][Next]_vars
Authorized == sent' # sent => enabled /\ granted /\ read' = version /\ version # 0 /\ (ballot' => counted)
OnlyPublic == [][Authorized]_vars
Small == version <= 3

THEOREM Safe == Spec => []Inv /\ OnlyPublic
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Current
<1>2. Inv /\ [Next]_vars => Inv' /\ Authorized
  <2>1. Inv /\ Lease => Inv' /\ Authorized BY SMT DEF Inv, TypeOK, Current, Lease, Authorized
  <2>2. Inv /\ Switch => Inv' /\ Authorized BY SMT DEF Inv, TypeOK, Current, Switch, Clear, Authorized
  <2>3. Inv /\ Change => Inv' /\ Authorized BY SMT DEF Inv, TypeOK, Current, Change, Clear, Authorized
  <2>4. Inv /\ Remove => Inv' /\ Authorized BY SMT DEF Inv, TypeOK, Current, Remove, Clear, Authorized
  <2>5. Inv /\ Project => Inv' /\ Authorized BY SMT DEF Inv, TypeOK, Current, Project, Authorized
  <2>6. Inv /\ UNCHANGED vars => Inv' /\ Authorized BY SMT DEF Inv, TypeOK, Current, vars, Authorized
  <2>7. Inv /\ Evict => Inv' /\ Authorized BY SMT DEF Inv, TypeOK, Current, Evict, Clear, Authorized
  <2>8. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec, OnlyPublic
====
