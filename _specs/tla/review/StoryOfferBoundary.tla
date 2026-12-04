---- MODULE StoryOfferBoundary ----
\* models: ui/src/features/work/ai-reviews.ts, ui/src/features/work/review-story.ts
EXTENDS Naturals
VARIABLES kind, failedMerge, included, count, offered
Member == INSTANCE StoryMembership
Offer == INSTANCE StoryOffer
\* words: Nine eligible rows are fixed; one more rendered row can cross the threshold.
Count(i) == IF i THEN 10 ELSE 9
\* words: The initial extra row is failed and does not count.
Init == Member!Init /\ Offer!Init
\* code: ui/src/features/work/review-story.ts:18
\* words: Refresh membership and threshold together from the additional rendered row.
Observe == Member!Observe /\ count' = Count(included') /\ Offer!Observe
\* words: Both display projections refresh together.
Next == Observe
\* words: The two projections agree on the total and offer; an excluded row cannot trigger the offer.
Joint == Member!Correct /\ Offer!Correct /\ count = Count(included) /\ offered = included
vars == <<kind, failedMerge, included, count, offered>>
\* words: The bounded display can refresh or stay unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Joint
BY DEF Init, Joint, Count, Member!Init, Member!Correct, Member!Kinds, Offer!Init, Offer!Correct, Offer!Counts
THEOREM Preservation == Joint /\ [Next]_vars => Joint'
BY DEF Joint, Next, Observe, Count, Member!Observe, Member!Eligible, Member!Correct, Member!Kinds, Offer!Observe, Offer!Correct, Offer!Counts, vars
====
