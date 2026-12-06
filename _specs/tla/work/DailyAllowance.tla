---- MODULE DailyAllowance ----
\* models: packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/budget.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/reads.mjs, packages/hobkin/src/cli/work/director.mjs, packages/hobkin/src/cli/work/commands.mjs
\* words: Pending allowance requests, grants and declines are scoped to the local day.
EXTENDS Naturals
VARIABLES today, raisedOn, askedOn, declinedOn, configured, raisedTo, last
\* words: These values form the complete modeled state.
vars == <<today, raisedOn, askedOn, declinedOn, configured, raisedTo, last>>

\* words: Day one starts on the standing budget, with no exception.
Init == today=1 /\ raisedOn=0 /\ askedOn=0 /\ declinedOn=0 /\ configured=1 /\ raisedTo=0 /\ last="none"

\* words: A new request is dated today (modeling the store write, not the director's request policy).
\* code: packages/hobkin/src/cli/work/store.mjs:383
Ask == askedOn'=today /\ last'="ask" /\ UNCHANGED <<today,raisedOn,declinedOn,configured,raisedTo>>

\* words: Accepting the proposed raise requires a current request and retires it.
\* code: packages/hobkin/src/cli/work/store.mjs:395
Grant == askedOn=today /\ raisedOn'=today /\ raisedTo'=2 /\ askedOn'=0 /\ declinedOn'=0 /\ last'="grant" /\ UNCHANGED <<today,configured>>

\* words: A positive number can also be granted without a pending request.
\* code: packages/hobkin/src/cli/work/store.mjs:393
Override == raisedOn'=today /\ raisedTo' \in {1,2} /\ askedOn'=0 /\ declinedOn'=0 /\ last'="override" /\ UNCHANGED <<today,configured>>

\* words: Declining clears the pending request and marks this day.
\* code: packages/hobkin/src/cli/work/store.mjs:388
Decline == askedOn'=0 /\ declinedOn'=today /\ last'="decline" /\ UNCHANGED <<today,configured,raisedOn,raisedTo>>

\* words: Changing the standing budget clears all temporary records.
\* code: packages/hobkin/src/cli/work/store.mjs:400
SetBudget == configured' \in {1,2} /\ raisedOn'=0 /\ raisedTo'=0 /\ askedOn'=0 /\ declinedOn'=0 /\ last'="budget" /\ UNCHANGED today

\* words: At midnight stored records remain, but comparisons now use the new date.
\* code: packages/hobkin/src/cli/work/store.mjs:374
Tomorrow == today=1 /\ today'=2 /\ last'="midnight" /\ UNCHANGED <<configured,raisedOn,raisedTo,askedOn,declinedOn>>

\* words: The raised amount applies only on the day for which it was granted.
Limit == IF raisedOn = today THEN raisedTo ELSE configured

\* words: Check both kinds of answer, reconfiguration, and midnight.
Next == Ask \/ Grant \/ Override \/ Decline \/ SetBudget \/ Tomorrow

\* words: Two dates and two positive amounts bound the check; zero marks no record.
TypeOK == today \in 1..2 /\ raisedOn \in 0..2 /\ askedOn \in 0..2 /\ declinedOn \in 0..2 /\ configured \in 1..2 /\ raisedTo \in 0..2 /\ last \in {"none","ask","grant","override","decline","budget","midnight"}

\* words: Yesterday's increase cannot alter a new day's or newly configured standing budget.
NoCarryOver == Limit \in 1..2 /\ (last \in {"midnight","budget"} => Limit = configured) /\ (last = "grant" => askedOn = 0)
====
