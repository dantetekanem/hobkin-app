---- MODULE SessionTierAdmission ----
\* models: packages/hobkin/src/cli/main.mjs, packages/hobkin/src/cli/tiers.mjs
EXTENDS Naturals

VARIABLES requested, admitted

\* words: The four public session tiers are the only valid choices.
Tiers == {"fast", "mid", "high", "max"}
\* words: Missing and invalid choices represent rejected requests.
Choices == Tiers \cup {"missing", "invalid"}
\* words: No request has been admitted initially.
Init == requested = "missing" /\ admitted = FALSE
\* code: packages/hobkin/src/cli/main.mjs:209
\* words: A request lacking a tier or naming an invalid tier is rejected.
Reject == /\ requested' \in Choices \ Tiers
          /\ admitted' = FALSE
\* code: packages/hobkin/src/cli/tiers.mjs:42
\* words: A request with an allowed tier may be admitted, assuming all other gates pass.
Admit == /\ requested' \in Tiers
         /\ admitted' = TRUE
\* words: The tier gate either rejects or admits the next request.
Next == Reject \/ Admit
\* words: Every admitted request has a tier allowed by the model-tier specification.
Safe == admitted => requested \in Tiers

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe

THEOREM StepSafety == Safe /\ Next => Safe'
BY DEF Safe, Next, Reject, Admit, Choices, Tiers
====
