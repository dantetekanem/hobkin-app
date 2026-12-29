---- MODULE GitHubRecovery ----
\* models: ui/src/features/onboarding/GitHubSetup.tsx ui/src/features/onboarding/NeedsReview.tsx host/src/setup-needs.ts integrations/github/host.ts ui/src/features/work/AiReviews.tsx ui/src/features/review/loader.ts
\* words: One failed github.com review. Setup checks the host's executable, not Terminal's PATH. Retrying the review is separate.
EXTENDS TLAPS
VARIABLES panel, observed, requested, shell, look, retry, refresh
vars == <<panel, observed, requested, shell, look, retry, refresh>>
Facts == {"absent", "managed", "system", "connected"}
View(f) == CASE f = "absent" -> "install"
             [] f = "connected" -> "ready"
             [] OTHER -> "signIn"
RetryKind(mode) == IF mode = "code" THEN "diff" ELSE "review"

Init == /\ panel = "closed" /\ observed = "unknown" /\ requested = "none"
        /\ shell \in BOOLEAN /\ look \in {"code", "graph"}
        /\ retry = "none" /\ refresh = FALSE

\* words: Opening the dialog or checking again requests only a read. Discard the old remedy first.
\* code: ui/src/features/onboarding/GitHubSetup.tsx:12
\* code: ui/src/features/onboarding/NeedsReview.tsx:270
Inspect == /\ panel \in {"closed","install","signIn","ready","failed"}
           /\ panel' = "reading" /\ observed' = "unknown" /\ refresh' = FALSE
           /\ UNCHANGED <<requested, shell, look, retry>>
\* words: A failed read cannot connect. Only a checked sign-in can trigger a refresh of disconnected lists.
\* code: host/src/setup-needs.ts:312
\* code: integrations/github/host.ts:58
Observe == /\ panel = "reading" /\ observed' \in Facts \cup {"unknown"}
           /\ panel' = IF observed' = "unknown" THEN "failed" ELSE View(observed')
           /\ refresh' \in BOOLEAN /\ (refresh' => observed' = "connected")
           /\ UNCHANGED <<requested, shell, look, retry>>
\* words: Only a press on a measured remedy requests installation or the existing private sign-in.
\* code: ui/src/features/onboarding/NeedsReview.tsx:328
Press == /\ panel \in {"install","signIn"} /\ requested' = panel /\ panel' = "busy"
         /\ UNCHANGED <<observed, shell, look, retry, refresh>>
\* words: A failure to start sign-in leaves the measured button available. No account was checked.
\* code: ui/src/features/onboarding/NeedsReview.tsx:300
Rejected == /\ panel = "busy" /\ requested = "signIn" /\ panel' = "signIn"
            /\ requested' = "none" /\ UNCHANGED <<observed, shell, look, retry, refresh>>
\* words: Install, sign-in or cancellation returned. Their result is not itself evidence of a working account.
\* code: ui/src/features/onboarding/NeedsReview.tsx:325
\* code: ui/src/features/onboarding/NeedsReview.tsx:352
Finish == /\ panel = "busy" /\ panel' = "reading" /\ observed' = "unknown" /\ requested' = "none"
          /\ UNCHANGED <<shell, look, retry, refresh>>
\* words: Closing, including a host change, discards the view and invalidates its callbacks. Late replies stutter.
\* code: ui/src/features/onboarding/NeedsReview.tsx:259
Close == /\ panel # "closed" /\ panel' = "closed" /\ observed' = "unknown"
         /\ requested' = "none" /\ refresh' = FALSE /\ UNCHANGED <<shell, look, retry>>
\* words: Outside the dialog the user can retry. Record the last request, not whether it succeeded.
\* code: ui/src/features/review/loader.ts:268
Retry == /\ panel = "closed" /\ retry' = RetryKind(look)
         /\ UNCHANGED <<panel, observed, requested, shell, look, refresh>>

Next == Inspect \/ Observe \/ Press \/ Rejected \/ Finish \/ Close \/ Retry
Spec == Init /\ [][Next]_vars
Safe == /\ panel \in {"closed","reading","failed","install","signIn","ready","busy"}
        /\ observed \in Facts \cup {"unknown"} /\ shell \in BOOLEAN
        /\ requested \in {"none","install","signIn"} /\ look \in {"code","graph"}
        /\ retry \in {"none",RetryKind(look)} /\ refresh \in BOOLEAN
        /\ (refresh => panel = "ready")
        /\ (panel = "busy" <=> requested # "none")
        /\ (panel = "busy" => observed \in Facts /\ requested = View(observed))
        /\ (panel \in {"closed","reading","failed"} <=> observed = "unknown")
        /\ (panel \in {"install","signIn","ready"} => panel = View(observed))

THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, Facts
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, vars, Next, Facts, View, Inspect, Observe, Press, Rejected, Finish, Close, Retry
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
THEOREM ByPressOnly == Safe /\ Next /\ requested = "none" /\ requested' # "none" => Press
BY SMT DEF Next, Inspect, Observe, Rejected, Finish, Close, Retry
THEOREM NoShellNeeded == Safe /\ observed = "managed" /\ ~shell /\ panel # "busy" => panel = "signIn"
BY SMT DEF Safe, View
THEOREM ReadyChecked == Safe /\ (panel = "ready" \/ refresh) => observed = "connected"
BY SMT DEF Safe, View
THEOREM NoAutoRetry == Next /\ retry' # retry => Retry
BY SMT DEF Next, Inspect, Observe, Press, Rejected, Finish, Close
THEOREM DiffOnly == Safe /\ look = "code" => retry # "review"
BY SMT DEF Safe, RetryKind
====
