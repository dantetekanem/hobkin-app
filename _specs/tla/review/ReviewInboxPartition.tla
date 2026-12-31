---- MODULE ReviewInboxPartition ----
\* models: packages/hobkin/src/cli/work/yolo-pass.mjs, packages/hobkin/src/cli/work/yolo-report.mjs, ui/src/features/work/yolo-inbox.ts, ui/src/features/work/ChangeReviewScreen.tsx
\* words: Change Review partitions each row into forUser, yolo, or queued so YOLO-managed changes and unstarted backlog never inflate the user's review inbox or badge while urgent user items always stay visible.
EXTENDS Naturals, TLAPS

Turns == {"yolo", "hobkin", "agent", "user"}
RowStates == {"ready", "reviewing", "waits_idle", "failed", "requested"}
Buckets == {"forUser", "yolo", "queued"}

\* words: Whether YOLO is active for the row's project, whose turn owns the change, the review row state, and whether a user merge failed.
VARIABLES yoloActive, turn, rowState, failedMerge
\* words: All modeled state variables.
vars == <<yoloActive, turn, rowState, failedMerge>>

\* words: Pure inbox bucket partition matching ui/src/features/work/yolo-inbox.ts.
Bucket ==
  IF failedMerge \/ rowState = "requested" THEN "forUser"
  ELSE IF yoloActive /\ turn # "user" THEN "yolo"
  ELSE IF rowState = "waits_idle" THEN "queued"
  ELSE "forUser"

\* words: Navbar badge contribution matching ChangeReviewScreen.tsx useReviewCount.
BadgeCount ==
  IF Bucket = "forUser" /\ ~failedMerge /\ rowState \in {"ready", "reviewing", "requested"} THEN 1 ELSE 0

\* words: Every variable stays in its finite type domain.
TypeOK == /\ yoloActive \in BOOLEAN
          /\ turn \in Turns
          /\ rowState \in RowStates
          /\ failedMerge \in BOOLEAN

\* words: A newly finished change starts under active YOLO as an unstarted queued review with no failed user merge.
Init == /\ yoloActive = TRUE
        /\ turn = "hobkin"
        /\ rowState = "waits_idle"
        /\ failedMerge = FALSE

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:458
\* words: Turning YOLO off or pausing the project returns ownership to the user.
ToggleYoloOff == /\ yoloActive
                 /\ yoloActive' = FALSE
                 /\ turn' = "user"
                 /\ UNCHANGED <<rowState, failedMerge>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:461
\* words: Turning YOLO on restores YOLO ownership classification for the change.
ToggleYoloOn == /\ ~yoloActive
                /\ yoloActive' = TRUE
                /\ \E t \in Turns : turn' = t
                /\ UNCHANGED <<rowState, failedMerge>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:463
\* words: A permanent policy hold or exhausted retries escalates the change from YOLO to the user.
EscalateToUser == /\ yoloActive
                  /\ turn # "user"
                  /\ turn' = "user"
                  /\ UNCHANGED <<yoloActive, rowState, failedMerge>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:464
\* words: Clearing a user hold or resuming automated work moves ownership back into YOLO's pipeline.
ResumeYolo == /\ yoloActive
              /\ turn = "user"
              /\ \E t \in {"yolo", "hobkin", "agent"} : turn' = t
              /\ UNCHANGED <<yoloActive, rowState, failedMerge>>

\* code: ui/src/features/work/yolo-inbox.ts:48
\* words: An unstarted queued row begins reviewing when its slot opens.
StartReview == /\ rowState = "waits_idle"
               /\ rowState' = "reviewing"
               /\ UNCHANGED <<yoloActive, turn, failedMerge>>

\* code: ui/src/features/work/yolo-inbox.ts:74
\* words: A running review finishes as ready or failed.
FinishReview == /\ rowState = "reviewing"
                /\ \E s \in {"ready", "failed"} : rowState' = s
                /\ UNCHANGED <<yoloActive, turn, failedMerge>>

\* code: ui/src/features/work/yolo-inbox.ts:65
\* words: An explicit review request enters the requested state.
RequestReview == /\ rowState # "requested"
                 /\ rowState' = "requested"
                 /\ UNCHANGED <<yoloActive, turn, failedMerge>>

\* code: ui/src/features/work/yolo-inbox.ts:65
\* words: A user-ordered merge failure pins the row into the user's inbox regardless of YOLO ownership.
FailUserMerge == /\ ~failedMerge
                 /\ failedMerge' = TRUE
                 /\ UNCHANGED <<yoloActive, turn, rowState>>

\* words: Next-state relation over all inbox partition transitions.
Next == \/ ToggleYoloOff
        \/ ToggleYoloOn
        \/ EscalateToUser
        \/ ResumeYolo
        \/ StartReview
        \/ FinishReview
        \/ RequestReview
        \/ FailUserMerge

\* words: Full specification.
Spec == Init /\ [][Next]_vars

\* words: Every row maps to exactly one valid partition bucket.
ValidBucket == Bucket \in Buckets

\* words: Failed user merges and explicit review requests are always shown in the user's inbox.
UrgentAlwaysForUser == (failedMerge \/ rowState = "requested") => Bucket = "forUser"

\* words: While YOLO is active and owns the change, it never clutters the user's inbox or badge unless urgent.
YoloOwnedNeverForUser ==
  (yoloActive /\ turn # "user" /\ ~failedMerge /\ rowState # "requested") => (Bucket = "yolo" /\ BadgeCount = 0)

\* words: When YOLO is off or paused, nothing stays hidden in the YOLO bucket.
YoloOffNeverInYolo == ~yoloActive => Bucket # "yolo"

\* words: Unstarted backlog rows behind keptCurrent never inflate the user's badge count.
UnstartedBacklogExcludedFromBadge == (rowState = "waits_idle" /\ ~failedMerge) => BadgeCount = 0

\* words: Combined inductive safety invariant.
Inv == /\ TypeOK
       /\ ValidBucket
       /\ UrgentAlwaysForUser
       /\ YoloOwnedNeverForUser
       /\ YoloOffNeverInYolo
       /\ UnstartedBacklogExcludedFromBadge

LEMMA InitInv == Init => Inv
  BY DEF Init, Inv, TypeOK, ValidBucket, UrgentAlwaysForUser, YoloOwnedNeverForUser,
         YoloOffNeverInYolo, UnstartedBacklogExcludedFromBadge,
         Bucket, BadgeCount, Turns, RowStates, Buckets

LEMMA StepInv == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE ToggleYoloOff
  BY <1>1 DEF Inv, TypeOK, ValidBucket, UrgentAlwaysForUser, YoloOwnedNeverForUser,
              YoloOffNeverInYolo, UnstartedBacklogExcludedFromBadge,
              ToggleYoloOff, Bucket, BadgeCount, Turns, RowStates, Buckets
<1>2. CASE ToggleYoloOn
  BY <1>2 DEF Inv, TypeOK, ValidBucket, UrgentAlwaysForUser, YoloOwnedNeverForUser,
              YoloOffNeverInYolo, UnstartedBacklogExcludedFromBadge,
              ToggleYoloOn, Bucket, BadgeCount, Turns, RowStates, Buckets
<1>3. CASE EscalateToUser
  BY <1>3 DEF Inv, TypeOK, ValidBucket, UrgentAlwaysForUser, YoloOwnedNeverForUser,
              YoloOffNeverInYolo, UnstartedBacklogExcludedFromBadge,
              EscalateToUser, Bucket, BadgeCount, Turns, RowStates, Buckets
<1>4. CASE ResumeYolo
  BY <1>4 DEF Inv, TypeOK, ValidBucket, UrgentAlwaysForUser, YoloOwnedNeverForUser,
              YoloOffNeverInYolo, UnstartedBacklogExcludedFromBadge,
              ResumeYolo, Bucket, BadgeCount, Turns, RowStates, Buckets
<1>5. CASE StartReview
  BY <1>5 DEF Inv, TypeOK, ValidBucket, UrgentAlwaysForUser, YoloOwnedNeverForUser,
              YoloOffNeverInYolo, UnstartedBacklogExcludedFromBadge,
              StartReview, Bucket, BadgeCount, Turns, RowStates, Buckets
<1>6. CASE FinishReview
  BY <1>6 DEF Inv, TypeOK, ValidBucket, UrgentAlwaysForUser, YoloOwnedNeverForUser,
              YoloOffNeverInYolo, UnstartedBacklogExcludedFromBadge,
              FinishReview, Bucket, BadgeCount, Turns, RowStates, Buckets
<1>7. CASE RequestReview
  BY <1>7 DEF Inv, TypeOK, ValidBucket, UrgentAlwaysForUser, YoloOwnedNeverForUser,
              YoloOffNeverInYolo, UnstartedBacklogExcludedFromBadge,
              RequestReview, Bucket, BadgeCount, Turns, RowStates, Buckets
<1>8. CASE FailUserMerge
  BY <1>8 DEF Inv, TypeOK, ValidBucket, UrgentAlwaysForUser, YoloOwnedNeverForUser,
              YoloOffNeverInYolo, UnstartedBacklogExcludedFromBadge,
              FailUserMerge, Bucket, BadgeCount, Turns, RowStates, Buckets
<1>9. CASE UNCHANGED vars
  BY <1>9 DEF Inv, TypeOK, ValidBucket, UrgentAlwaysForUser, YoloOwnedNeverForUser,
              YoloOffNeverInYolo, UnstartedBacklogExcludedFromBadge,
              Bucket, BadgeCount, vars
<1>10. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9 DEF Next

THEOREM PartitionSafety == Spec => []Inv
  BY InitInv, StepInv, PTL DEF Spec
====
