---- MODULE WorkReadScope ----
\* models: packages/hobkin/src/cli/work/one-read.mjs, packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/director.mjs, packages/hobkin/src/cli/work/commands.mjs, packages/hobkin/src/cli/work/reads.mjs, packages/hobkin/src/cli/work/proofs.mjs, packages/hobkin/src/cli/work/unmerged.mjs
\* models: packages/hobkin/src/cli/application.mjs, packages/hobkin/src/cli/pending-read.mjs, packages/hobkin/src/cli/work/yolo.mjs, packages/hobkin/src/cli/work/yolo-report.mjs, packages/hobkin/src/cli/work/land-offer.mjs
\* words: Nested Work, Pending and readiness reads share one load per key until the outer return or an explicit invalidation.
EXTENDS Naturals, TLAPS
VARIABLES depth, source, cached, observed, atRead, loads, everLeft
vars == <<depth, source, cached, observed, atRead, loads, everLeft>>

\* One key in a synchronous look, not a snapshot across awaits, external writes or director handoffs.
\* Zero is an empty slot. loads counts physical loads in this scope since invalidation; everLeft records coverage only.
Init == /\ depth = 0 /\ source = 1 /\ cached = 0 /\ loads = 0
        /\ observed = 0 /\ atRead = 0 /\ everLeft = FALSE

\* words: A nested reader uses the outer map, including when it has already loaded proof history.
\* code: packages/hobkin/src/cli/work/one-read.mjs:12
Enter == /\ depth < 6 /\ depth' = depth + 1
         /\ UNCHANGED <<source, cached, observed, atRead, loads, everLeft>>

\* words: A miss loads the source; a direct read outside a scope retains nothing.
\* code: packages/hobkin/src/cli/work/one-read.mjs:23
Read == /\ observed' = IF depth = 0 \/ cached = 0 THEN source ELSE cached
        /\ atRead' = source
        /\ cached' = IF depth = 0 THEN 0 ELSE observed'
        /\ loads' = IF depth > 0 /\ cached = 0 THEN loads + 1 ELSE loads
        /\ UNCHANGED <<source, depth, everLeft>>

\* words: An append invalidates its record key. Proof results are read-only during a look.
\* code: packages/hobkin/src/cli/work/store.mjs:152
Write == /\ source' = 3 - source /\ cached' = 0 /\ loads' = 0
         /\ UNCHANGED <<depth, observed, atRead, everLeft>>

\* words: A normal return or exception clears only the outermost look.
\* code: packages/hobkin/src/cli/work/one-read.mjs:17
Leave == /\ depth > 0 /\ depth' = depth - 1 /\ everLeft' = TRUE
         /\ cached' = IF depth = 1 THEN 0 ELSE cached
         /\ loads' = IF depth = 1 THEN 0 ELSE loads
         /\ UNCHANGED <<source, observed, atRead>>

Next == Enter \/ Read \/ Write \/ Leave
Spec == Init /\ [][Next]_vars
TypeOK == /\ depth \in 0..6 /\ source \in 1..2 /\ cached \in 0..2
          /\ observed \in 0..2 /\ atRead \in 0..2 /\ loads \in Nat /\ everLeft \in BOOLEAN
\* words: A read gives the local version it saw; no scoped result escapes.
NoStaleLocalRead == observed = atRead /\ (depth = 0 => cached = 0)
\* words: The first reader loads once. All others use that same result until invalidation.
OneLoad == (cached = 0 /\ loads = 0) \/ (cached = source /\ loads = 1)
Inv == TypeOK /\ NoStaleLocalRead /\ OneLoad

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, NoStaleLocalRead, OneLoad
LEMMA Preserve == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Enter
  BY <1>1, SMT DEF Enter, Inv, TypeOK, NoStaleLocalRead, OneLoad
<1>2. CASE Read
  BY <1>2, SMT DEF Read, Inv, TypeOK, NoStaleLocalRead, OneLoad
<1>3. CASE Write
  BY <1>3, SMT DEF Write, Inv, TypeOK, NoStaleLocalRead, OneLoad
<1>4. CASE Leave
  BY <1>4, SMT DEF Leave, Inv, TypeOK, NoStaleLocalRead, OneLoad
<1>5. CASE UNCHANGED vars
  BY <1>5 DEF vars, Inv, TypeOK, NoStaleLocalRead, OneLoad
<1>6. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next
THEOREM AlwaysSafe == Spec => []Inv
  BY Initial, Preserve, PTL DEF Spec
====
