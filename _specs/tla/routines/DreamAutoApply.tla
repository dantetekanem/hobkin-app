---- MODULE DreamAutoApply ----
\* models: packages/hobkin/src/cli/dream/auto-apply.mjs, packages/hobkin/src/cli/dream/apply.mjs, packages/hobkin/src/cli/dream.mjs
\* words: Dreaming auto-applies only safe reversible proposals when autoApply is active, routes outward/destructive/private proposals to approval, reverts any filesystem boundary violation before completing, and undoes applied edits without clobbering newer user edits.
EXTENDS TLAPS

CONSTANTS SafeIds, UnsafeIds

ASSUME DisjointProposals == SafeIds \cap UnsafeIds = {}

AllIds == SafeIds \cup UnsafeIds
Phases == {"idle", "applying"}
Statuses == {"pending", "applying", "applied", "asked", "failed", "undone"}

VARIABLES autoApplySetting, phase, status, boundaryViolation, userEdited, userEditClobbered
vars == <<autoApplySetting, phase, status, boundaryViolation, userEdited, userEditClobbered>>

TypeOK ==
  /\ autoApplySetting \in BOOLEAN
  /\ phase \in Phases
  /\ status \in [AllIds -> Statuses]
  /\ boundaryViolation \in BOOLEAN
  /\ userEdited \in [SafeIds -> BOOLEAN]
  /\ userEditClobbered \in BOOLEAN

Init ==
  /\ autoApplySetting = TRUE
  /\ phase = "idle"
  /\ status = [p \in AllIds |-> "pending"]
  /\ boundaryViolation = FALSE
  /\ userEdited = [p \in SafeIds |-> FALSE]
  /\ userEditClobbered = FALSE

\* code: packages/hobkin/src/cli/dream/config.mjs:121
ToggleAutoApply ==
  /\ phase = "idle"
  /\ autoApplySetting' = ~autoApplySetting
  /\ UNCHANGED <<phase, status, boundaryViolation, userEdited, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/auto-apply.mjs:99
StartSafeAutoApply(p) ==
  /\ p \in SafeIds
  /\ phase = "idle"
  /\ autoApplySetting = TRUE
  /\ status[p] = "pending"
  /\ phase' = "applying"
  /\ status' = [status EXCEPT ![p] = "applying"]
  /\ boundaryViolation' = FALSE
  /\ UNCHANGED <<autoApplySetting, userEdited, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/recalibration.mjs:131
RouteToApproval(p) ==
  /\ p \in AllIds
  /\ phase = "idle"
  /\ status[p] = "pending"
  /\ (p \in UnsafeIds \/ ~autoApplySetting)
  /\ status' = [status EXCEPT ![p] = "asked"]
  /\ UNCHANGED <<autoApplySetting, phase, boundaryViolation, userEdited, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/auto-apply.mjs:226
AttemptBoundaryViolation ==
  /\ phase = "applying"
  /\ ~boundaryViolation
  /\ boundaryViolation' = TRUE
  /\ UNCHANGED <<autoApplySetting, phase, status, userEdited, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream.mjs:493
CommitAutoApply(p) ==
  /\ p \in SafeIds
  /\ phase = "applying"
  /\ status[p] = "applying"
  /\ phase' = "idle"
  /\ status' = [status EXCEPT ![p] = "applied"]
  /\ boundaryViolation' = FALSE
  /\ UNCHANGED <<autoApplySetting, userEdited, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/auto-apply.mjs:368
EscalateNeedsApproval(p) ==
  /\ p \in SafeIds
  /\ phase = "applying"
  /\ status[p] = "applying"
  /\ phase' = "idle"
  /\ status' = [status EXCEPT ![p] = "asked"]
  /\ boundaryViolation' = FALSE
  /\ UNCHANGED <<autoApplySetting, userEdited, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/auto-apply.mjs:491
FailAutoApply(p) ==
  /\ p \in SafeIds
  /\ phase = "applying"
  /\ status[p] = "applying"
  /\ phase' = "idle"
  /\ status' = [status EXCEPT ![p] = "failed"]
  /\ boundaryViolation' = FALSE
  /\ UNCHANGED <<autoApplySetting, userEdited, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/apply.mjs:397
UserEditAppliedFile(p) ==
  /\ p \in SafeIds
  /\ phase = "idle"
  /\ status[p] = "applied"
  /\ ~userEdited[p]
  /\ userEdited' = [userEdited EXCEPT ![p] = TRUE]
  /\ UNCHANGED <<autoApplySetting, phase, status, boundaryViolation, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/apply.mjs:401
UndoApplied(p) ==
  /\ p \in SafeIds
  /\ phase = "idle"
  /\ status[p] = "applied"
  /\ status' = [status EXCEPT ![p] = "undone"]
  /\ UNCHANGED <<autoApplySetting, phase, boundaryViolation, userEdited, userEditClobbered>>

Next ==
  \/ ToggleAutoApply
  \/ \E p \in SafeIds : StartSafeAutoApply(p)
  \/ \E p \in AllIds : RouteToApproval(p)
  \/ AttemptBoundaryViolation
  \/ \E p \in SafeIds : CommitAutoApply(p)
  \/ \E p \in SafeIds : EscalateNeedsApproval(p)
  \/ \E p \in SafeIds : FailAutoApply(p)
  \/ \E p \in SafeIds : UserEditAppliedFile(p)
  \/ \E p \in SafeIds : UndoApplied(p)

UnsafeNeverAutoApplied ==
  \A p \in UnsafeIds : status[p] \in {"pending", "asked"}

NoBoundaryViolationAtRest ==
  (phase = "idle") => ~boundaryViolation

ApplyingOnlyWhenActive ==
  \A p \in AllIds : (status[p] = "applying") => (phase = "applying" /\ p \in SafeIds)

AtMostOneApplying ==
  \A p, q \in AllIds : (status[p] = "applying" /\ status[q] = "applying") => (p = q)

NeverClobbersUserEdits ==
  ~userEditClobbered

Inv ==
  /\ TypeOK
  /\ UnsafeNeverAutoApplied
  /\ NoBoundaryViolationAtRest
  /\ ApplyingOnlyWhenActive
  /\ AtMostOneApplying
  /\ NeverClobbersUserEdits

Spec == Init /\ [][Next]_vars

LEMMA InitHolds == Init => Inv
  BY DEF Init, Inv, TypeOK, Phases, Statuses, AllIds,
         UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
         ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE ToggleAutoApply
  BY <1>1 DEF ToggleAutoApply, Inv, TypeOK, Phases, Statuses, AllIds,
              UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
              ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits
<1>2. ASSUME NEW p \in SafeIds, StartSafeAutoApply(p) PROVE Inv'
  BY <1>2, DisjointProposals DEF StartSafeAutoApply, Inv, TypeOK, Phases, Statuses, AllIds,
              UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
              ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits
<1>3. ASSUME NEW p \in AllIds, RouteToApproval(p) PROVE Inv'
  BY <1>3, DisjointProposals DEF RouteToApproval, Inv, TypeOK, Phases, Statuses, AllIds,
              UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
              ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits
<1>4. CASE AttemptBoundaryViolation
  BY <1>4 DEF AttemptBoundaryViolation, Inv, TypeOK, Phases, Statuses, AllIds,
              UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
              ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits
<1>5. ASSUME NEW p \in SafeIds, CommitAutoApply(p) PROVE Inv'
  BY <1>5, DisjointProposals DEF CommitAutoApply, Inv, TypeOK, Phases, Statuses, AllIds,
              UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
              ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits
<1>6. ASSUME NEW p \in SafeIds, EscalateNeedsApproval(p) PROVE Inv'
  BY <1>6, DisjointProposals DEF EscalateNeedsApproval, Inv, TypeOK, Phases, Statuses, AllIds,
              UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
              ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits
<1>7. ASSUME NEW p \in SafeIds, FailAutoApply(p) PROVE Inv'
  BY <1>7, DisjointProposals DEF FailAutoApply, Inv, TypeOK, Phases, Statuses, AllIds,
              UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
              ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits
<1>8. ASSUME NEW p \in SafeIds, UserEditAppliedFile(p) PROVE Inv'
  BY <1>8, DisjointProposals DEF UserEditAppliedFile, Inv, TypeOK, Phases, Statuses, AllIds,
              UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
              ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits
<1>9. ASSUME NEW p \in SafeIds, UndoApplied(p) PROVE Inv'
  BY <1>9, DisjointProposals DEF UndoApplied, Inv, TypeOK, Phases, Statuses, AllIds,
              UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
              ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits
<1>10. CASE UNCHANGED vars
  BY <1>10 DEF vars, Inv, TypeOK, Phases, Statuses, AllIds,
               UnsafeNeverAutoApplied, NoBoundaryViolationAtRest,
               ApplyingOnlyWhenActive, AtMostOneApplying, NeverClobbersUserEdits
<1>11. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next

THEOREM AlwaysSafe == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec
====
