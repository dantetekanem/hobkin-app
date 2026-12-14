---- MODULE SpecCriterionProjection ----
\* models: shared/review/draft.ts, shared/review/complete.ts, shared/review/validate.ts, host/src/review/engine-facts.ts
\* words: Host projection of a spec criterion tracks resolved test wiring, local or explicit manual proof, model suggestions, and host test-outcome enrichment.
EXTENDS TLAPS
VARIABLES specStatus, source, testOutcome, wired, proven, suggested, enriched
\* words: All projected fields of a non-retired spec criterion.
vars == <<specStatus, source, testOutcome, wired, proven, suggested, enriched>>

\* words: A spec is active, draft, or dropped.
SpecStatuses == {"active", "draft", "dropped"}
\* words: Resolved proof kinds and manual-receipt states for a non-retired criterion.
Sources == {"missing", "prose", "manual-unverified", "manual-passed", "manual-failed", "manual-stale", "test-missing", "test-present"}
\* words: Execution outcomes for a resolved named test, or none when no named test was resolved.
TestOutcomes == {"none", "not-run", "failed", "passed", "ci-only"}

\* words: Every field stays in its domain, and a test outcome exists exactly when a named test is resolved.
TypeOK == /\ specStatus \in SpecStatuses
          /\ source \in Sources
          /\ testOutcome \in TestOutcomes
          /\ wired \in BOOLEAN
          /\ proven \in BOOLEAN
          /\ suggested \in BOOLEAN
          /\ enriched \in BOOLEAN
          /\ (source = "test-present" <=> testOutcome # "none")

\* words: A new projection starts active with no proof, no host wire, no model suggestion, and no enrichment.
Init == /\ specStatus = "active"
        /\ source = "missing"
        /\ testOutcome = "none"
        /\ wired = FALSE
        /\ proven = FALSE
        /\ suggested = FALSE
        /\ enriched = FALSE

\* code: shared/review/draft.ts:340
\* words: Drafting a criterion wires only an existing named test and marks it proven only on a non-dropped spec with a local test pass or verified passing manual receipt for this candidate.
Read == /\ specStatus' \in SpecStatuses
        /\ source' \in Sources
        /\ testOutcome' \in IF source' = "test-present" THEN {"not-run", "failed", "passed", "ci-only"} ELSE {"none"}
        /\ wired' = (source' = "test-present")
        /\ proven' = (specStatus' # "dropped" /\ ((source' = "test-present" /\ testOutcome' = "passed") \/ source' = "manual-passed"))
        /\ suggested' = FALSE
        /\ enriched' = FALSE

\* code: shared/review/complete.ts:159
\* words: Completion may attach a model-suggested proves wire, but never certifies a host wire or promotes criterion proof.
Suggest == /\ ~suggested
           /\ suggested' = TRUE
           /\ UNCHANGED <<specStatus, source, testOutcome, wired, proven, enriched>>

\* code: host/src/review/engine-facts.ts:304
\* words: Host enrichment updates a host-wired test outcome and promotes or demotes proof on non-dropped specs only for local passes, never for dropped specs or CI-only runs.
Enrich == /\ wired
          /\ \E outcome \in {"passed", "failed", "ci-only"} :
               /\ testOutcome' = outcome
               /\ proven' = (specStatus # "dropped" /\ outcome = "passed")
               /\ enriched' = TRUE
               /\ UNCHANGED <<specStatus, source, wired, suggested>>

\* words: The review alternates host drafting, model suggestions, and host test-outcome enrichment.
Next == Read \/ Suggest \/ Enrich

\* words: Allow any sequence of host drafts, model suggestions, host enrichments, and stuttering steps.
Spec == Init /\ [][Next]_vars

\* words: A host-certified proves wire exists iff an existing named test was resolved at head, independent of test outcome or spec status.
WiredMatchesResolvedTest == wired = (source = "test-present")

\* words: A criterion is proven iff the spec is not dropped and either its host-wired test passed locally or an explicit passing manual receipt verified this candidate.
ProvenRequiresLocalOrManualPass == proven = (specStatus # "dropped" /\ ((wired /\ testOutcome = "passed") \/ source = "manual-passed"))

\* words: Draft or active unverified prose, unverified/failed/stale manual checks, missing tests, and non-passing or CI-only tests are never proven.
UnverifiedNeverProven == proven => (specStatus # "dropped" /\ source \in {"test-present", "manual-passed"} /\ (source = "test-present" => testOutcome = "passed"))

\* words: Dropped specs are never proven.
DroppedNeverProven == specStatus = "dropped" => ~proven

\* words: CI-only test outcomes never prove a criterion.
CiOnlyNeverProven == testOutcome = "ci-only" => ~proven

\* words: Full inductive invariant combining types, host wiring, and proof soundness.
Invariant == TypeOK /\ WiredMatchesResolvedTest /\ ProvenRequiresLocalOrManualPass

LEMMA InitHolds == Init => Invariant
  BY DEF Init, Invariant, TypeOK, WiredMatchesResolvedTest, ProvenRequiresLocalOrManualPass, SpecStatuses, Sources, TestOutcomes

LEMMA StepKeeps == Invariant /\ [Next]_vars => Invariant'
<1> SUFFICES ASSUME Invariant, [Next]_vars PROVE Invariant'
  OBVIOUS
<1>1. CASE Read
  BY <1>1 DEF Invariant, TypeOK, WiredMatchesResolvedTest, ProvenRequiresLocalOrManualPass, Read, SpecStatuses, Sources, TestOutcomes
<1>2. CASE Suggest
  BY <1>2 DEF Invariant, TypeOK, WiredMatchesResolvedTest, ProvenRequiresLocalOrManualPass, Suggest
<1>3. CASE Enrich
  BY <1>3 DEF Invariant, TypeOK, WiredMatchesResolvedTest, ProvenRequiresLocalOrManualPass, Enrich, TestOutcomes
<1>4. CASE UNCHANGED vars
  BY <1>4 DEF Invariant, TypeOK, WiredMatchesResolvedTest, ProvenRequiresLocalOrManualPass, vars
<1>5. QED
  BY <1>1, <1>2, <1>3, <1>4 DEF Next

THEOREM AlwaysInvariant == Spec => []Invariant
  BY InitHolds, StepKeeps, PTL DEF Spec

THEOREM AlwaysSound == Spec => [](UnverifiedNeverProven /\ DroppedNeverProven /\ CiOnlyNeverProven)
<1>1. Invariant => (UnverifiedNeverProven /\ DroppedNeverProven /\ CiOnlyNeverProven)
  BY DEF Invariant, TypeOK, WiredMatchesResolvedTest, ProvenRequiresLocalOrManualPass, UnverifiedNeverProven, DroppedNeverProven, CiOnlyNeverProven, Sources, TestOutcomes
<1>2. QED
  BY AlwaysInvariant, <1>1, PTL
====
