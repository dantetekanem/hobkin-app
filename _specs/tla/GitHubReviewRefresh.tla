---- MODULE GitHubReviewRefresh ----
\* models: integrations/github/window/GitHubScreen.tsx, integrations/github/window/pull-reviews.ts, integrations/github/window/rows.tsx, ui/src/features/work/use-review-list.ts, ui/src/features/work/review-list-follow.ts

VARIABLES cached, failed, reading

\* words: The page has not yet read the review list.
Init == /\ cached = "none"
        /\ failed = FALSE /\ reading = TRUE

\* words: An explicit refresh keeps the previous list and clears its last error while the new request runs.
\* code: ui/src/features/work/use-review-list.ts:37
BeginRefresh == /\ UNCHANGED cached /\ reading' = TRUE /\ failed' = FALSE

\* code: ui/src/features/work/use-review-list.ts:48
\* words: A successful refresh replaces the cached list and clears the error.
Read == /\ cached' \in {"badges", "empty"}
        /\ failed' = FALSE /\ reading' = FALSE

\* code: ui/src/features/work/use-review-list.ts:50
\* words: A failed refresh keeps the prior list but sets the error.
Fail == /\ UNCHANGED cached
        /\ failed' = TRUE /\ reading' = FALSE

\* words: A refresh can either supply the latest list or fail.
Next == BeginRefresh \/ Read \/ Fail

\* words: A cached result is visible only when the last refresh did not fail.
ShowsReviews == cached = "badges" /\ ~failed

\* words: On the connected GitHub page the alert follows the refresh error.
ShowsAlert == failed

\* words: The error alert never appears beside AI reviews from the old list.
NoStaleReviews == ~(ShowsAlert /\ ShowsReviews)

\* words: A successful refresh with AI reviews makes them visible.
ShowsCurrentReviews == (~failed /\ cached = "badges") => ShowsReviews
====
