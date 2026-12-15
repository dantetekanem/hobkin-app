---- MODULE PropertyRunner ----
\* models: packages/hobkin/src/cli/work/verification/engine.mjs, packages/hobkin/src/cli/work/verification/hegel.mjs, packages/hobkin/src/cli/work/verification/bombadil.mjs, packages/hobkin/src/cli/work/verification/sandbox.mjs
\* words: One approved rule on a pinned commit. A new finding needs two matching observations. Replaying a previously confirmed finding is read-only.
EXTENDS TLAPS

VARIABLES browser, consent, isolated, saved, phase, observed, matched
vars == <<browser, consent, isolated, saved, phase, observed, matched>>

\* words: Consent is scoped to the rule digest. Isolated means the sandbox and all declared inputs are available.
Allowed == isolated /\ (~browser \/ consent)
TypeOK == /\ browser \in BOOLEAN /\ consent \in BOOLEAN /\ isolated \in BOOLEAN
          /\ saved \in BOOLEAN /\ observed \in BOOLEAN /\ matched \in BOOLEAN
          /\ phase \in {"new", "testing", "confirming", "unknown", "passed", "violated"}

Init == /\ browser \in BOOLEAN /\ consent \in BOOLEAN /\ isolated \in BOOLEAN /\ saved \in BOOLEAN
        /\ phase = "new" /\ observed = FALSE /\ matched = FALSE

\* code: packages/hobkin/src/cli/work/verification/engine.mjs:35
\* words: Work approved the digest. A browser launch additionally requires explicit browser consent.
Launch == /\ phase = "new" /\ Allowed /\ phase' = "testing"
          /\ UNCHANGED <<browser, consent, isolated, saved, observed, matched>>

\* code: packages/hobkin/src/cli/work/verification/engine.mjs:44
\* words: Bad inputs, missing isolation, adapter errors, interrupted checks and non-reproducing traces give no verdict.
Unknown == /\ phase \in {"new", "testing", "confirming"} /\ phase' = "unknown"
           /\ UNCHANGED <<browser, consent, isolated, saved, observed, matched>>

\* code: packages/hobkin/src/cli/work/verification/engine.mjs:46
\* words: A completed positive run may pass, but a positive result during confirmation is inconclusive.
Pass == /\ phase = "testing" /\ phase' = "passed"
        /\ UNCHANGED <<browser, consent, isolated, saved, observed, matched>>

\* code: packages/hobkin/src/cli/work/verification/hegel.mjs:287
\* words: Discovery returned a candidate. Confirm that exact trace in a new workspace before saving it.
Candidate == /\ phase = "testing" /\ ~saved /\ phase' = "confirming" /\ observed' = TRUE
             /\ UNCHANGED <<browser, consent, isolated, saved, matched>>

\* code: packages/hobkin/src/cli/work/verification/hegel.mjs:303
\* words: A second observation matches the candidate or the previously saved evidence. Browser checks reuse the same approved binary trace.
Confirm == /\ (phase = "confirming" \/ (phase = "testing" /\ saved))
           /\ phase' = "violated" /\ matched' = TRUE
           /\ UNCHANGED <<browser, consent, isolated, saved, observed>>

Next == Launch \/ Unknown \/ Pass \/ Candidate \/ Confirm
Spec == Init /\ [][Next]_vars

\* words: Without permission and isolation there is no execution and no verdict.
Permitted == (phase \notin {"new", "unknown"} => Allowed)
\* words: Violations require a matching replay; failure to reproduce a new finding cannot become a pass.
Confirmed == /\ (phase = "confirming" => observed)
             /\ (phase = "violated" => matched /\ (saved \/ observed))
             /\ (phase \in {"new", "testing", "passed"} => ~observed)
Inv == TypeOK /\ Permitted /\ Confirmed

LEMMA InitHolds == Init => Inv
  BY DEF Init, Inv, TypeOK, Permitted, Confirmed, Allowed

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Launch
  BY <1>1 DEF Launch, Inv, TypeOK, Permitted, Confirmed, Allowed
<1>2. CASE Unknown
  BY <1>2 DEF Unknown, Inv, TypeOK, Permitted, Confirmed, Allowed
<1>3. CASE Pass
  BY <1>3 DEF Pass, Inv, TypeOK, Permitted, Confirmed, Allowed
<1>4. CASE Candidate
  BY <1>4 DEF Candidate, Inv, TypeOK, Permitted, Confirmed, Allowed
<1>5. CASE Confirm
  BY <1>5 DEF Confirm, Inv, TypeOK, Permitted, Confirmed, Allowed
<1>6. CASE UNCHANGED vars
  BY <1>6 DEF vars, Inv, TypeOK, Permitted, Confirmed, Allowed
<1>7. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec
====
