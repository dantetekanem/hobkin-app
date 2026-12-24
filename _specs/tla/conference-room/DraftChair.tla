---- MODULE DraftChair ----
\* models: integrations/conference-room/facilitator.ts
\* models: integrations/conference-room/protocol.ts
\* models: integrations/conference-room/contributions.ts
\* words: For each new subject, a joined agent can repair its own invalid draft once. Passing the floor never casts a ballot or changes the panel.
EXTENDS Naturals, TLAPS
CONSTANT N
ASSUME Panel == N \in Nat /\ 3 <= N /\ N <= 10
\* One live drive, after the join barrier. Positions are indices in the
\* immutable member order; actor 0 means that no motion was published.
\* Collapse the finite research and notebook sequence to one optional detour. After
\* publication, Facilitator models discussion, amendments and voting.
VARIABLES phase, chair, repaired, detour, author
vars == <<phase, chair, repaired, detour, author>>
Init == /\ phase = "draft" /\ chair = 1 /\ author = 0
        /\ repaired = FALSE /\ detour = FALSE
\* code: integrations/conference-room/contributions.ts:203
Lookup == /\ phase = "draft" /\ ~detour /\ ~repaired /\ detour' = TRUE
          /\ UNCHANGED <<phase, chair, repaired, author>>
\* code: integrations/conference-room/contributions.ts:142
Repair == /\ phase = "draft" /\ ~repaired /\ repaired' = TRUE
          /\ UNCHANGED <<phase, chair, detour, author>>
\* code: integrations/conference-room/facilitator.ts:64
Pass == /\ phase = "draft" /\ repaired /\ chair < N
        /\ chair' = chair + 1 /\ repaired' = FALSE /\ detour' = FALSE
        /\ UNCHANGED <<phase, author>>
\* code: integrations/conference-room/facilitator.ts:66
Exhaust == /\ phase = "draft" /\ repaired /\ chair = N /\ phase' = "blocked"
           /\ UNCHANGED <<chair, repaired, detour, author>>
\* code: integrations/conference-room/facilitator.ts:114
Publish == /\ phase = "draft" /\ phase' = "open" /\ author' = chair
           /\ UNCHANGED <<chair, repaired, detour>>
\* code: integrations/conference-room/contributions.ts:134
Interrupt == /\ phase = "draft" /\ phase' = "stopped"
             /\ UNCHANGED <<chair, repaired, detour, author>>
Next == Lookup \/ Repair \/ Pass \/ Exhaust \/ Publish \/ Interrupt
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
TypeOK == /\ phase \in {"draft","blocked","open","stopped"}
          /\ chair \in 1..N /\ author \in 0..N
          /\ repaired \in BOOLEAN /\ detour \in BOOLEAN
OwnDraft == /\ (phase = "open" => author = chair)
            /\ (phase # "open" => author = 0)
            /\ (phase = "blocked" => repaired /\ chair = N)
Settles == (phase = "draft") ~> (phase # "draft")
Inv == TypeOK /\ OwnDraft
THEOREM Safe == Spec => []Inv
<1>1. Init => Inv BY SMT, Panel DEF Inv, Init, TypeOK, OwnDraft
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Lookup => Inv' BY SMT DEF Inv, TypeOK, OwnDraft, Lookup
  <2>2. Inv /\ Repair => Inv' BY SMT DEF Inv, TypeOK, OwnDraft, Repair
  <2>3. Inv /\ Pass => Inv' BY SMT, Panel DEF Inv, TypeOK, OwnDraft, Pass
  <2>4. Inv /\ Exhaust => Inv' BY SMT DEF Inv, TypeOK, OwnDraft, Exhaust
  <2>5. Inv /\ Publish => Inv' BY SMT, Panel DEF Inv, TypeOK, OwnDraft, Publish
  <2>6. Inv /\ Interrupt => Inv' BY SMT DEF Inv, TypeOK, OwnDraft, Interrupt
  <2>7. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, OwnDraft
  <2>8. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
