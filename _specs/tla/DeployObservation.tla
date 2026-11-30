---- MODULE DeployObservation ----
\* models: packages/hobkin/src/cli/work/deploys.mjs
EXTENDS Naturals, TLAPS
VARIABLE state
\* words: A deployment handed off awaits evidence of its outcome.
Init == state = "deploying"
\* words: A live observation with sufficient monitoring, or no monitoring, can settle a deployment; a regression settles it as regressed.
\* code: packages/hobkin/src/cli/work/deploys.mjs:240
Accept(live, regression, unmonitored, minutes) ==
  live /\ (regression \/ unmonitored \/ minutes >= 30)
\* words: A valid observation records its outcome, never treating regression as live.
\* code: packages/hobkin/src/cli/work/deploys.mjs:257
Observe(live, regression, unmonitored, minutes) ==
  /\ state = "deploying"
  /\ Accept(live, regression, unmonitored, minutes)
  /\ state' = IF regression THEN "regressed" ELSE "live"
\* words: Explore representative readings at either side of the monitoring threshold.
Next == \E l,r,u \in BOOLEAN, m \in {0,29,30}: Observe(l,r,u,m)
\* words: A deployment has one of three outcomes.
TypeOK == state \in {"deploying", "regressed", "live"}
\* words: In every observation that records live, live evidence exists and regression is absent.
THEOREM LiveEvidence == \A l,r,u \in BOOLEAN, m \in Nat:
  (Observe(l,r,u,m) /\ state' = "live") => (l /\ ~r /\ (u \/ m >= 30))
BY SMT DEF Observe, Accept
\* words: The initial outcome is valid and observations preserve valid outcomes.
THEOREM InitType == Init => TypeOK
BY SMT DEF Init, TypeOK
THEOREM StepType == TypeOK /\ Next => TypeOK'
BY SMT DEF TypeOK, Next, Observe
====
