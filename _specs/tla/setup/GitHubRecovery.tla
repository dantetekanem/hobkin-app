---- MODULE GitHubRecovery ----
\* models: ui/src/features/onboarding/NeedsReview.tsx ui/src/features/onboarding/NeedsPanel.tsx ui/src/features/onboarding/Storyteller.tsx ui/src/features/onboarding/GitHubSetup.tsx packages/hobkin/src/cli/setup.mjs host/src/setup-needs.ts host/src/setup/sign-in.ts integrations/github/host.ts ui/src/features/work/AiReviews.tsx ui/src/features/review/loader.ts
\* words: First setup and Check this Mac offer a combined press. A review offers separate presses. Only an authenticated github.com account read establishes readiness.
EXTENDS TLAPS
VARIABLES panel, observed, requested, full, shell, look, retry, refresh
vars == <<panel, observed, requested, full, shell, look, retry, refresh>>
\* Managed and system are installed executables that explicitly require login. Unknown includes network and malformed replies.
SignedOut == {"managed","system"}
Facts == SignedOut \cup {"absent","connected","unknown"}
View(f) == CASE f = "absent" -> "install"
             [] f = "connected" -> "ready"
             [] f = "unknown" -> "failed"
             [] OTHER -> "signIn"
Rest == {"install","signIn","ready","failed"}
Working == {"installing","checking","starting","approving","verifying"}
RetryKind(mode) == IF mode = "code" THEN "diff" ELSE "review"

Init == /\ panel = "before" /\ observed = "unknown" /\ requested = "none"
        /\ full \in BOOLEAN /\ shell \in BOOLEAN /\ look \in {"code", "graph"}
        /\ retry = "none" /\ refresh = FALSE

\* words: Opening or looking again is read-only. The previous confirmation is not displayed while checking.
\* code: ui/src/features/onboarding/NeedsReview.tsx:302
Inspect == /\ panel \in Rest \cup {"before","closed","left"}
           /\ panel' = "reading" /\ observed' = "unknown" /\ refresh' = FALSE
           /\ UNCHANGED <<requested, full, shell, look, retry>>

\* words: Only an authorized, successful install with an explicit sign-in remedy can proceed to login. No second login after a failed verification.
\* code: packages/hobkin/src/cli/setup.mjs:213
\* code: host/src/setup-needs.ts:315
\* code: ui/src/features/onboarding/NeedsReview.tsx:382
\* code: integrations/github/host.ts:58
Observe == /\ panel \in {"reading","checking","verifying"} /\ observed' \in Facts
           /\ IF panel = "checking" /\ observed' \in SignedOut
              THEN /\ panel' = "starting" /\ requested' = requested
              ELSE /\ panel' = View(observed') /\ requested' = "none"
           /\ refresh' \in BOOLEAN /\ (refresh' => observed' = "connected")
           /\ UNCHANGED <<full, shell, look, retry>>

\* words: The label and the operation agree. Plain Install in the focused dialog does not authorize login.
\* code: ui/src/features/onboarding/NeedsReview.tsx:248
\* code: ui/src/features/onboarding/NeedsReview.tsx:362
Press == /\ panel \in {"install","signIn"}
         /\ requested' = IF panel = "install" /\ full THEN "both" ELSE panel
         /\ panel' = IF panel = "install" THEN "installing" ELSE "starting"
         /\ UNCHANGED <<observed, full, shell, look, retry, refresh>>

\* words: Only a finished combined install gets the intermediate account check. Failure and plain install go directly to final verification.
\* code: ui/src/features/onboarding/NeedsReview.tsx:380
Installed == /\ panel = "installing"
             /\ panel' \in {"checking","verifying"} /\ (panel' = "checking" => requested = "both")
             /\ observed' = "unknown" /\ UNCHANGED <<requested, full, shell, look, retry, refresh>>

\* words: One challenge is visible for the current attempt. The user opens GitHub, or cancels.
\* code: ui/src/features/onboarding/NeedsReview.tsx:348
Challenge == /\ panel = "starting" /\ panel' = "approving"
             /\ UNCHANGED <<observed, requested, full, shell, look, retry, refresh>>

\* words: Rejection, cancellation, failure and a successful login exit all need a new account read.
\* code: ui/src/features/onboarding/NeedsReview.tsx:398
\* code: ui/src/features/onboarding/NeedsReview.tsx:419
Finish == /\ panel \in {"starting","approving"} /\ panel' = "verifying" /\ observed' = "unknown"
          /\ UNCHANGED <<requested, full, shell, look, retry, refresh>>

\* words: No GitHub connection is required to continue. A chosen connection holds navigation through its final check.
\* code: ui/src/features/onboarding/NeedsPanel.tsx:59
\* code: ui/src/features/onboarding/Storyteller.tsx:1114
Continue == /\ full /\ panel \in Rest \cup {"reading"} /\ requested = "none"
            /\ panel' = "left" /\ observed' = "unknown" /\ refresh' = FALSE
            /\ UNCHANGED <<requested, full, shell, look, retry>>

\* words: Unmount, including a host change, forgets approval and invalidates callbacks. Late replies stutter.
\* code: ui/src/features/onboarding/NeedsReview.tsx:289
Close == /\ panel \in Rest \cup Working \cup {"reading"} /\ panel' = "closed"
         /\ observed' = "unknown" /\ requested' = "none" /\ refresh' = FALSE
         /\ UNCHANGED <<full, shell, look, retry>>

\* words: The user can retry after closing a review's dialog. Retrying a diff still requests no AI review.
\* code: ui/src/features/review/loader.ts:268
Retry == /\ ~full /\ panel = "closed" /\ retry' = RetryKind(look)
         /\ UNCHANGED <<panel, observed, requested, full, shell, look, refresh>>

Next == Inspect \/ Observe \/ Press \/ Installed \/ Challenge \/ Finish \/ Continue \/ Close \/ Retry
Spec == Init /\ [][Next]_vars
Safe == /\ panel \in Rest \cup Working \cup {"before","reading","left","closed"}
        /\ observed \in Facts /\ full \in BOOLEAN /\ shell \in BOOLEAN
        /\ requested \in {"none","both","install","signIn"} /\ look \in {"code","graph"}
        /\ retry \in {"none",RetryKind(look)} /\ refresh \in BOOLEAN
        /\ (full => retry = "none") /\ (refresh => panel = "ready")
        /\ (panel \in Working <=> requested # "none")
        /\ (requested = "both" => full) /\ (requested = "install" => ~full)
        /\ (panel = "installing" => observed = "absent" /\ requested \in {"install","both"})
        /\ (panel = "checking" => requested = "both")
        /\ (panel \in {"starting","approving"} => observed \in SignedOut /\ requested \in {"both","signIn"})
        /\ (panel \in {"before","reading","closed","left","checking","verifying"} => observed = "unknown")
        /\ (panel \in Rest => panel = View(observed))

THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe, Facts, SignedOut, Rest, Working
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, vars, Next, Facts, SignedOut, View, Rest, Working, Inspect, Observe, Press, Installed, Challenge, Finish, Continue, Close, Retry
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
THEOREM ByPressOnly == Safe /\ Next /\ requested = "none" /\ requested' # "none" => Press
BY SMT DEF Safe, Next, Working, Inspect, Observe, Installed, Challenge, Finish, Continue, Close, Retry
THEOREM LoginAuthorized == Safe /\ Next /\ panel' = "starting" =>
    (Press /\ panel = "signIn") \/ (full /\ requested = "both" /\ panel = "checking" /\ observed' \in SignedOut)
BY SMT DEF Safe, Next, View, Inspect, Observe, Press, Installed, Challenge, Finish, Continue, Close, Retry
THEOREM SetupOwnsLogin == Safe /\ Observe /\ panel = "checking" /\ observed' \in SignedOut =>
    panel' = "starting" /\ requested' = "both"
BY SMT DEF Safe, Observe
THEOREM ReadyChecked == Safe /\ (panel = "ready" \/ refresh) => observed = "connected"
BY SMT DEF Safe, View, Rest
THEOREM NoShellNeeded == Safe /\ observed = "managed" /\ ~shell /\ panel \notin Working => panel = "signIn"
BY SMT DEF Safe, View, Rest
THEOREM HoldWhileConnecting == Safe /\ Continue => panel \notin Working
BY SMT DEF Safe, Continue
THEOREM NoAutoRetry == Next /\ retry' # retry => Retry
BY SMT DEF Next, Inspect, Observe, Press, Installed, Challenge, Finish, Continue, Close
THEOREM DiffOnly == Safe /\ look = "code" => retry # "review"
BY SMT DEF Safe, RetryKind
====
