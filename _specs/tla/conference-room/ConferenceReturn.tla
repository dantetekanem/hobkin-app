---- MODULE ConferenceReturn ----
\* models: integrations/conference-room/journal-domain.ts
\* models: integrations/conference-room/coordinator.ts
\* models: packages/hobkin/src/cli/restricted-sessions.mjs
\* models: packages/hobkin/src/cli/hobkins.mjs
\* words: A completed decision can resume a volunteer's own chat once, never while the room holds anyone.
EXTENDS Naturals, TLAPS
\* Project one seat and one immutable reservation token. held denotes the batch:
\* every seat is released in the same store transaction. available combines matching
\* identity, a prior completed turn, no competing owner and a usable local harness.
\* A superseded round is not a final confirmation. History reads do not claim tokens.
\* Work permissions are not modeled; this proves admission, not model compliance.
VARIABLES phase, held, opted, adopted, wants, available, valid, claim, starts, late
vars == <<phase, held, opted, adopted, wants, available, valid, claim, starts, late>>
TypeOK == /\ phase \in {"room", "confirmed", "completed", "cancelled"}
          /\ held \in BOOLEAN /\ opted \in BOOLEAN /\ adopted \in BOOLEAN
          /\ wants \in BOOLEAN /\ available \in BOOLEAN /\ valid \in BOOLEAN
          /\ claim \in {"none", "pending", "started", "discarded"}
          /\ starts \in 0..1 /\ late \in BOOLEAN
Admission == /\ (wants => adopted)
             /\ (claim # "none" => ~held /\ opted /\ wants /\ available /\ phase = "completed")
             /\ (starts = 1 <=> claim = "started")
             /\ (phase \in {"room", "confirmed"} => held)
Inv == TypeOK /\ Admission

\* code: packages/hobkin/src/cli/restricted-sessions.mjs:62
Init == /\ phase = "room" /\ held = TRUE /\ valid = TRUE
        /\ opted \in BOOLEAN /\ adopted \in BOOLEAN /\ available \in BOOLEAN
        /\ wants = FALSE /\ claim = "none" /\ starts = 0 /\ late = FALSE
\* code: integrations/conference-room/journal-domain.ts:238
Choose == /\ phase = "room" /\ phase' = "confirmed" /\ wants' \in BOOLEAN
          /\ (wants' => adopted)
          /\ UNCHANGED <<held, opted, adopted, available, valid, claim, starts, late>>
\* code: integrations/conference-room/journal-domain.ts:245
Unanimous == /\ phase = "confirmed" /\ phase' = "completed"
             /\ UNCHANGED <<held, opted, adopted, wants, available, valid, claim, starts, late>>
\* code: integrations/conference-room/journal-domain.ts:263
Cancel == /\ phase \in {"room","confirmed"} /\ phase' = "cancelled"
          /\ UNCHANGED <<held, opted, adopted, wants, available, valid, claim, starts, late>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:154
Release == /\ phase \in {"completed","cancelled"} /\ held /\ held' = FALSE
           /\ claim' = IF opted /\ valid /\ phase = "completed" /\ wants /\ available
                        THEN "pending" ELSE "none"
           /\ UNCHANGED <<phase, opted, adopted, wants, available, valid, starts, late>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:173
Start == /\ claim = "pending" /\ valid /\ starts' = starts + 1 /\ claim' = "started"
         /\ UNCHANGED <<phase, held, opted, adopted, wants, available, valid, late>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:171
Revoke == /\ valid /\ valid' = FALSE
          /\ UNCHANGED <<phase, held, opted, adopted, wants, available, claim, starts, late>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:175
Discard == /\ claim = "pending" /\ ~valid /\ claim' = "discarded"
           /\ UNCHANGED <<phase, held, opted, adopted, wants, available, valid, starts, late>>
\* A duplicate or stale callback cannot consume a hold in another generation.
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:152
Replay == /\ ~held /\ ~late /\ late' = TRUE
          /\ UNCHANGED <<phase, held, opted, adopted, wants, available, valid, claim, starts>>

Next == Choose \/ Unanimous \/ Cancel \/ Release \/ Start \/ Revoke \/ Discard \/ Replay
Spec == Init /\ [][Next]_vars
Guard == /\ (starts' # starts => ~held /\ valid /\ starts = 0 /\ starts' = 1)
         /\ (~held => ~held')
Once == [][Guard]_vars

THEOREM Safe == Spec => []Inv /\ Once
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Admission
<1>2. Inv /\ [Next]_vars => Inv' /\ Guard
  <2>1. Inv /\ Choose => Inv' /\ Guard BY SMT DEF Inv, TypeOK, Admission, Choose, Guard
  <2>2. Inv /\ Unanimous => Inv' /\ Guard BY SMT DEF Inv, TypeOK, Admission, Unanimous, Guard
  <2>3. Inv /\ Cancel => Inv' /\ Guard BY SMT DEF Inv, TypeOK, Admission, Cancel, Guard
  <2>4. Inv /\ Release => Inv' /\ Guard BY SMT DEF Inv, TypeOK, Admission, Release, Guard
  <2>5. Inv /\ Start => Inv' /\ Guard BY SMT DEF Inv, TypeOK, Admission, Start, Guard
  <2>6. Inv /\ Revoke => Inv' /\ Guard BY SMT DEF Inv, TypeOK, Admission, Revoke, Guard
  <2>7. Inv /\ Discard => Inv' /\ Guard BY SMT DEF Inv, TypeOK, Admission, Discard, Guard
  <2>8. Inv /\ Replay => Inv' /\ Guard BY SMT DEF Inv, TypeOK, Admission, Replay, Guard
  <2>9. Inv /\ UNCHANGED vars => Inv' /\ Guard BY SMT DEF vars, Inv, TypeOK, Admission, Guard
  <2>10. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec, Once
====
