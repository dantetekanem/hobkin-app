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
\* The host attempts the handoff once, after unanimous review and before release.
\* The writer finishes independently. This proves admission, not report quality.
\* A superseded round is not a final confirmation. History reads do not claim tokens.
\* Work permissions are not modeled; this proves admission, not model compliance.
VARIABLES phase, held, opted, adopted, wants, available, valid, claim, starts, late, reportOnly, delegated
vars == <<phase, held, opted, adopted, wants, available, valid, claim, starts, late, reportOnly, delegated>>
TypeOK == /\ phase \in {"room", "confirmed", "reviewed", "completed", "cancelled"}
          /\ reportOnly \in BOOLEAN /\ delegated \in BOOLEAN
          /\ held \in BOOLEAN /\ opted \in BOOLEAN /\ adopted \in BOOLEAN
          /\ wants \in BOOLEAN /\ available \in BOOLEAN /\ valid \in BOOLEAN
          /\ claim \in {"none", "pending", "started", "discarded"}
          /\ starts \in 0..1 /\ late \in BOOLEAN
Admission == /\ (wants => adopted /\ ~reportOnly)
             /\ (claim # "none" => delegated /\ ~reportOnly /\ ~held /\ opted /\ wants /\ available /\ phase = "completed")
             /\ (starts = 1 <=> claim = "started")
             /\ (phase \in {"room", "confirmed", "reviewed"} => held)
             /\ (delegated => phase = "completed" /\ opted)
Inv == TypeOK /\ Admission

\* code: packages/hobkin/src/cli/restricted-sessions.mjs:95
Init == /\ phase = "room" /\ held = TRUE /\ valid = TRUE
        /\ reportOnly \in BOOLEAN /\ delegated = FALSE
        /\ opted \in BOOLEAN /\ adopted \in BOOLEAN /\ available \in BOOLEAN
        /\ wants = FALSE /\ claim = "none" /\ starts = 0 /\ late = FALSE
\* code: integrations/conference-room/journal-domain.ts:312
Choose == /\ phase = "room" /\ phase' = "confirmed" /\ wants' \in BOOLEAN
          /\ (wants' => adopted /\ ~reportOnly)
          /\ UNCHANGED <<held, opted, adopted, available, valid, claim, starts, late, reportOnly, delegated>>
\* code: integrations/conference-room/journal-domain.ts:317
Unanimous == /\ phase = "confirmed" /\ phase' = "reviewed" /\ delegated' = delegated
             /\ UNCHANGED <<held, opted, adopted, wants, available, valid, claim, starts, late, reportOnly>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:64
Delegate == /\ phase = "reviewed" /\ held /\ ~delegated /\ phase' = "completed"
             /\ (delegated' = FALSE \/ (valid /\ opted /\ delegated' = TRUE))
             /\ UNCHANGED <<held, opted, adopted, wants, available, valid, claim, starts, late, reportOnly>>
\* code: integrations/conference-room/journal-domain.ts:335
Cancel == /\ phase \in {"room","confirmed"} /\ phase' = "cancelled"
          /\ UNCHANGED <<held, opted, adopted, wants, available, valid, claim, starts, late, reportOnly, delegated>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:202
Release == /\ phase \in {"completed","cancelled"} /\ held /\ held' = FALSE
           /\ claim' = IF ~reportOnly /\ delegated /\ opted /\ valid /\ phase = "completed" /\ wants /\ available
                        THEN "pending" ELSE "none"
           /\ UNCHANGED <<phase, opted, adopted, wants, available, valid, starts, late, reportOnly, delegated>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:221
Start == /\ claim = "pending" /\ valid /\ starts' = starts + 1 /\ claim' = "started"
         /\ UNCHANGED <<phase, held, opted, adopted, wants, available, valid, late, reportOnly, delegated>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:219
Revoke == /\ valid /\ valid' = FALSE
          /\ UNCHANGED <<phase, held, opted, adopted, wants, available, claim, starts, late, reportOnly, delegated>>
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:223
Discard == /\ claim = "pending" /\ ~valid /\ claim' = "discarded"
           /\ UNCHANGED <<phase, held, opted, adopted, wants, available, valid, starts, late, reportOnly, delegated>>
\* A duplicate or stale callback cannot consume a hold in another generation.
\* code: packages/hobkin/src/cli/restricted-sessions.mjs:200
Replay == /\ ~held /\ ~late /\ late' = TRUE
          /\ UNCHANGED <<phase, held, opted, adopted, wants, available, valid, claim, starts, reportOnly, delegated>>

Next == Choose \/ Unanimous \/ Delegate \/ Cancel \/ Release \/ Start \/ Revoke \/ Discard \/ Replay
Spec == Init /\ [][Next]_vars
Guard == /\ (starts' # starts => ~held /\ valid /\ starts = 0 /\ starts' = 1)
         /\ (delegated' # delegated => ~delegated /\ valid /\ held /\ phase = "reviewed")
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
  <2>9. Inv /\ Delegate => Inv' /\ Guard BY SMT DEF Inv, TypeOK, Admission, Delegate, Guard
  <2>10. Inv /\ UNCHANGED vars => Inv' /\ Guard BY SMT DEF vars, Inv, TypeOK, Admission, Guard
  <2>11. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec, Once
====
