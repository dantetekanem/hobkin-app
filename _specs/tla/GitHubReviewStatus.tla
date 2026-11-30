---- MODULE GitHubReviewStatus ----
EXTENDS TLAPS
\* models: integrations/github/host/gh.ts
VARIABLES decision, changes, approval, asked, rollup, review, checks
Decisions == {"approved", "changes-requested", "waiting", "none"}
Rollups == {"SUCCESS", "FAILURE", "ERROR", "PENDING", "EXPECTED", "none"}

\* words: A required review decision takes precedence; changes outweigh approvals, and requests follow both.
ReviewOf(d, c, a, r) == IF d # "none" THEN d
  ELSE IF c THEN "changes-requested" ELSE IF a THEN "approved" ELSE IF r THEN "waiting" ELSE "none"

\* words: The last commit's rollup becomes one of four displayed check statuses.
ChecksOf(s) == CASE s = "SUCCESS" -> "passing"
  [] s \in {"FAILURE", "ERROR"} -> "failing"
  [] s \in {"PENDING", "EXPECTED"} -> "pending"
  [] OTHER -> "none"

\* words: Begin with no review decision, requests, or check rollup.
Init == /\ decision = "none" /\ changes = FALSE /\ approval = FALSE /\ asked = FALSE
        /\ rollup = "none" /\ review = "none" /\ checks = "none"

\* code: integrations/github/host/gh.ts:97
\* words: Observe the review decision and the fallback evidence without changing checks.
ObserveReview == /\ decision' \in Decisions /\ changes' \in BOOLEAN
                 /\ approval' \in BOOLEAN /\ asked' \in BOOLEAN
                 /\ review' = ReviewOf(decision', changes', approval', asked')
                 /\ UNCHANGED <<rollup, checks>>

\* code: integrations/github/host/gh.ts:114
\* words: Observe the check rollup without changing review status.
ObserveChecks == /\ rollup' \in Rollups /\ checks' = ChecksOf(rollup')
                 /\ UNCHANGED <<decision, changes, approval, asked, review>>

Next == ObserveReview \/ ObserveChecks

\* words: Both displayed statuses match their source evidence.
Inv == /\ decision \in Decisions /\ changes \in BOOLEAN /\ approval \in BOOLEAN /\ asked \in BOOLEAN
       /\ rollup \in Rollups
       /\ review = ReviewOf(decision, changes, approval, asked)
       /\ checks = ChecksOf(rollup)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Decisions, Rollups, ReviewOf, ChecksOf

THEOREM Preservation == Inv /\ Next => Inv'
<1>1. Inv /\ ObserveReview => Inv'
  BY SMT DEF Inv, ObserveReview
<1>2. Inv /\ ObserveChecks => Inv'
  BY SMT DEF Inv, ObserveChecks
<1> QED BY <1>1, <1>2 DEF Next

THEOREM RequiredDecision == Inv /\ decision # "none" => review = decision
BY SMT DEF Inv, ReviewOf

THEOREM FailingRollup == Inv /\ rollup \in {"FAILURE", "ERROR"} => checks = "failing"
BY SMT DEF Inv, ChecksOf
====
