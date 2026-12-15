---- MODULE PropertyReview ----
\* models: host/src/review/property-verification.ts, host/src/review/assessment.ts, packages/change-review/src/property-evidence.ts, packages/hobkin/src/cli/work/yolo-pass.mjs
\* words: Exact-head read-only property verification in Change Review and YOLO automatic merge. Confirmed violations withhold green safe verdicts and hold YOLO automatic merge for that exact commit without triggering automatic fixes or blocking manual merges, while pending/error states never become green and never block YOLO.
EXTENDS TLAPS
CONSTANTS Heads, NoHead
ASSUME NoHeadFresh == NoHead \notin Heads

EvStates == {"none", "pending", "running", "stalled", "interrupted", "unavailable", "passed", "violated"}
NonGreenStates == {"pending", "running", "stalled", "interrupted", "unavailable"}
DeployStates == {"none", "safe", "risky", "no-verdict"}
MergeRoutes == {"none", "yolo", "manual"}

VARIABLES cur, evidence, reviewHead, baseDeploy, shownDeploy, shownProperty, autoFixDispatched, mergedBy, mergedHead, mergedEvidence, rested
vars == <<cur, evidence, reviewHead, baseDeploy, shownDeploy, shownProperty, autoFixDispatched, mergedBy, mergedHead, mergedEvidence, rested>>

\* words: Overlay exact-head property evidence onto a Change Review deploy verdict: confirmed violations withhold safe without elevating to risky; non-violations never alter deploy.
OverlayDeploy(base, ev) == IF base = "safe" /\ ev = "violated" THEN "no-verdict" ELSE base

\* words: YOLO automatic merge requires a safe review of the exact current head and no confirmed property violation at that exact head.
YoloAllowed(h) == reviewHead = h /\ baseDeploy = "safe" /\ evidence[h] # "violated"

\* words: Every variable stays within its domain.
TypeOK == /\ cur \in Heads
          /\ evidence \in [Heads -> EvStates]
          /\ reviewHead \in Heads \cup {NoHead}
          /\ baseDeploy \in DeployStates
          /\ shownDeploy \in DeployStates
          /\ shownProperty \in EvStates
          /\ autoFixDispatched \in BOOLEAN
          /\ mergedBy \in MergeRoutes
          /\ mergedHead \in Heads \cup {NoHead}
          /\ mergedEvidence \in EvStates
          /\ rested \in BOOLEAN

\* words: The change starts at some commit with no property evidence, no review yet, no automatic fix, and no merge.
Init == /\ cur \in Heads
        /\ evidence = [h \in Heads |-> "none"]
        /\ reviewHead = NoHead
        /\ baseDeploy = "none"
        /\ shownDeploy = "none"
        /\ shownProperty = "none"
        /\ autoFixDispatched = FALSE
        /\ mergedBy = "none"
        /\ mergedHead = NoHead
        /\ mergedEvidence = "none"
        /\ rested = FALSE

\* code: packages/hobkin/src/cli/work/verification/evidence.mjs:15
\* words: Approved property verification records an exact-head state for commit h, independent of Change Review.
RecordEvidence(h, s) == /\ mergedBy = "none"
                        /\ h \in Heads /\ s \in EvStates \ {"none"}
                        /\ evidence' = [evidence EXCEPT ![h] = s]
                        /\ UNCHANGED <<cur, reviewHead, baseDeploy, shownDeploy, shownProperty, autoFixDispatched, mergedBy, mergedHead, mergedEvidence, rested>>

\* code: packages/hobkin/src/cli/work/verification/evidence.mjs:42
\* words: Unapproving a property removes its evidence from readVerification for commit h.
WithdrawApproval(h) == /\ mergedBy = "none"
                       /\ h \in Heads /\ evidence[h] # "none"
                       /\ evidence' = [evidence EXCEPT ![h] = "none"]
                       /\ UNCHANGED <<cur, reviewHead, baseDeploy, shownDeploy, shownProperty, autoFixDispatched, mergedBy, mergedHead, mergedEvidence, rested>>

\* code: host/src/review/seat.ts:319
\* words: Change Review completes for the exact current head with base verdict d and overlays exact-head property evidence read-only without invoking automatic fixes.
RunReview(d) == /\ mergedBy = "none"
                /\ d \in {"safe", "risky", "no-verdict"}
                /\ reviewHead' = cur
                /\ baseDeploy' = d
                /\ shownDeploy' = OverlayDeploy(d, evidence[cur])
                /\ shownProperty' = evidence[cur]
                /\ autoFixDispatched' = FALSE
                /\ UNCHANGED <<cur, evidence, mergedBy, mergedHead, mergedEvidence, rested>>

\* code: host/src/review/assessment.ts:795
\* words: Live read-only assessment view re-overlays current exact-head property evidence without running an LLM or mutating persisted state.
RefreshView == /\ mergedBy = "none"
               /\ shownProperty' = evidence[cur]
               /\ shownDeploy' = IF reviewHead = cur THEN OverlayDeploy(baseDeploy, evidence[cur]) ELSE "none"
               /\ UNCHANGED <<cur, evidence, reviewHead, baseDeploy, autoFixDispatched, mergedBy, mergedHead, mergedEvidence, rested>>

\* code: host/src/review/carry.ts:354
\* words: The branch moves to a different commit; any prior commit's review and overlaid property verdict stop applying to the new head.
MoveHead(h) == /\ mergedBy = "none"
               /\ h \in Heads /\ h # cur
               /\ cur' = h
               /\ shownDeploy' = "none"
               /\ shownProperty' = "none"
               /\ autoFixDispatched' = FALSE
               /\ UNCHANGED <<evidence, reviewHead, baseDeploy, mergedBy, mergedHead, mergedEvidence, rested>>

\* code: host/src/review/reviews.ts:800
\* words: settleRisk dispatches an automatic fix only when the current exact head's visible assessment is risky.
SettleRisk == /\ mergedBy = "none"
              /\ ~autoFixDispatched
              /\ reviewHead = cur
              /\ shownDeploy = "risky"
              /\ autoFixDispatched' = TRUE
              /\ UNCHANGED <<cur, evidence, reviewHead, baseDeploy, shownDeploy, shownProperty, mergedBy, mergedHead, mergedEvidence, rested>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:447
\* words: YOLO automatic merge lands the exact current head only when reviewed safe at that head and no confirmed property violation exists for that head.
YoloMerge == /\ mergedBy = "none"
             /\ YoloAllowed(cur)
             /\ mergedBy' = "yolo"
             /\ mergedHead' = cur
             /\ mergedEvidence' = evidence[cur]
             /\ UNCHANGED <<cur, evidence, reviewHead, baseDeploy, shownDeploy, shownProperty, autoFixDispatched, rested>>

\* code: host/src/review/reviews.ts:2482
\* words: Explicit manual merge remains available to the user at the current head regardless of property verification state.
ManualMerge == /\ mergedBy = "none"
               /\ mergedBy' = "manual"
               /\ mergedHead' = cur
               /\ mergedEvidence' = evidence[cur]
               /\ UNCHANGED <<cur, evidence, reviewHead, baseDeploy, shownDeploy, shownProperty, autoFixDispatched, rested>>

\* words: Once merged by either route, the change rests without further transitions.
Rest == /\ mergedBy # "none"
        /\ rested' = TRUE
        /\ UNCHANGED <<cur, evidence, reviewHead, baseDeploy, shownDeploy, shownProperty, autoFixDispatched, mergedBy, mergedHead, mergedEvidence>>

\* words: Any verification update, review pass, live view refresh, head movement, risk settlement, automatic or manual merge, or terminal rest.
Next == \/ \E h \in Heads, s \in EvStates \ {"none"} : RecordEvidence(h, s)
        \/ \E h \in Heads : WithdrawApproval(h) \/ MoveHead(h)
        \/ \E d \in {"safe", "risky", "no-verdict"} : RunReview(d)
        \/ RefreshView \/ SettleRisk \/ YoloMerge \/ ManualMerge \/ Rest

\* words: All valid executions of exact-head property verification in Change Review and YOLO merge.
Spec == Init /\ [][Next]_vars

\* words: YOLO automatic merge never lands a commit with a confirmed property violation at that exact head.
YoloNeverMergesConfirmedViolation == (mergedBy = "yolo") => mergedEvidence # "violated"

\* words: Any merged change records a concrete full commit head.
MergedHasExactHead == (mergedBy # "none") => mergedHead \in Heads

\* words: A displayed deploy verdict is bound to the exact current head and matches the overlay rule.
ExactHeadOverlay == (shownDeploy # "none") => (reviewHead = cur /\ baseDeploy # "none" /\ shownDeploy = OverlayDeploy(baseDeploy, shownProperty))

\* words: A review displaying a confirmed property violation at the current head never displays a green safe verdict.
ConfirmedViolationNeverShownSafe == (shownProperty = "violated") => shownDeploy # "safe"

\* words: Property verification never turns a non-safe review verdict (no-verdict or risky) into a green safe verdict.
PropertyNeverUpgradesToSafe == (shownDeploy = "safe") => baseDeploy = "safe"

\* words: Automatic fixRisk is only ever triggered by a risky code review, never by a property violation alone.
PropertyNeverTriggersAutoFix == autoFixDispatched => baseDeploy = "risky"

\* words: Pending, running, stalled, interrupted, and unavailable states are disjoint from passed and violated.
NonGreenDistinct == \A h \in Heads : (evidence[h] \in NonGreenStates) => (evidence[h] # "passed" /\ evidence[h] # "violated")

\* words: Combined inductive safety invariant.
Safe == /\ TypeOK
        /\ YoloNeverMergesConfirmedViolation
        /\ MergedHasExactHead
        /\ ExactHeadOverlay
        /\ ConfirmedViolationNeverShownSafe
        /\ PropertyNeverUpgradesToSafe
        /\ PropertyNeverTriggersAutoFix
        /\ NonGreenDistinct

THEOREM InitialSafety == Init => Safe
  BY NoHeadFresh DEF Init, Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy

THEOREM PreserveSafety == Safe /\ [Next]_vars => Safe'
<1> SUFFICES ASSUME Safe, [Next]_vars PROVE Safe'
  OBVIOUS
<1>1. ASSUME NEW h \in Heads, NEW s \in EvStates \ {"none"}, RecordEvidence(h, s) PROVE Safe'
  BY <1>1, NoHeadFresh DEF Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy, RecordEvidence
<1>2. ASSUME NEW h \in Heads, WithdrawApproval(h) PROVE Safe'
  BY <1>2, NoHeadFresh DEF Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy, WithdrawApproval
<1>3. ASSUME NEW h \in Heads, MoveHead(h) PROVE Safe'
  BY <1>3, NoHeadFresh DEF Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy, MoveHead
<1>4. ASSUME NEW d \in {"safe", "risky", "no-verdict"}, RunReview(d) PROVE Safe'
  BY <1>4, NoHeadFresh DEF Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy, RunReview
<1>5. CASE RefreshView
  BY <1>5, NoHeadFresh DEF Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy, RefreshView
<1>6. CASE SettleRisk
  BY <1>6, NoHeadFresh DEF Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy, SettleRisk
<1>7. CASE YoloMerge
  BY <1>7, NoHeadFresh DEF Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy, YoloMerge, YoloAllowed
<1>8. CASE ManualMerge
  BY <1>8, NoHeadFresh DEF Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy, ManualMerge
<1>9. CASE Rest
  BY <1>9 DEF Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy, Rest
<1>10. CASE UNCHANGED vars
  BY <1>10 DEF Safe, TypeOK, EvStates, NonGreenStates, DeployStates, MergeRoutes,
    YoloNeverMergesConfirmedViolation, MergedHasExactHead, ExactHeadOverlay,
    ConfirmedViolationNeverShownSafe, PropertyNeverUpgradesToSafe, PropertyNeverTriggersAutoFix, NonGreenDistinct, OverlayDeploy, vars
<1>11. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
  BY InitialSafety, PreserveSafety, PTL DEF Spec
====
