--------------------------- MODULE ChatLoginRecovery ---------------------------
\* models: host/src/signin.ts, host/src/owner.ts, ui/src/features/chat/chat-store.ts
\* words: A deliberate Chat sign-in holds one host slot through Pi and refresh; it never sends the failed turn.
EXTENDS TLAPS

CONSTANTS Failures, Seats, FirstSeat, None
ASSUME IdsOK == None \notin Failures /\ FirstSeat \in Seats

VARIABLES latest, main, request, requestedSeat, phase, via, cause, target, approved, reservation,
          lastFailure, outcome, chatSurface
vars == <<latest, main, request, requestedSeat, phase, via, cause, target, approved, reservation,
          lastFailure, outcome, chatSurface>>

\* Identities abstract exact reply IDs and main session objects, not a provider name or a conversation title.
\* Scope: a live host and a supported Pi OAuth provider with a refreshable main session. Provider/transport
\* errors before reservation, prompts/credentials within Pi, and non-Chat sign-ins are outside this model.
\* The surface projects non-command draft text, attachments, the configured model, and replay count.
\* Consuming a literal /login command is not a draft loss. Normal user sends/edits are outside the recovery flow.
Surface == <<"draft", "attachments", "configured-model", "no-replay">>
MaybeFailure == Failures \cup {None}
FinishingApproved == {"before-main", "in-main", "approved-catalog"}
FinishingOther == {"failed-catalog", "cancelled-catalog"}
Outcomes == {"none", "completed", "refresh-failed", "failed", "cancelled"}

TypeOK ==
  /\ latest \in MaybeFailure /\ main \in Seats
  /\ request \in MaybeFailure /\ requestedSeat \in Seats
  /\ phase \in {"idle", "interactive", "aborting"} \cup FinishingApproved \cup FinishingOther
  /\ via \in {"none", "cta", "slash"} /\ cause \in MaybeFailure /\ target \in Seats
  /\ approved \in BOOLEAN /\ reservation \in BOOLEAN /\ lastFailure \in MaybeFailure /\ outcome \in Outcomes

Init ==
  /\ latest = None /\ main = FirstSeat /\ request = None /\ requestedSeat = FirstSeat
  /\ phase = "idle" /\ via = "none" /\ cause = None /\ target = FirstSeat /\ approved = FALSE
  /\ reservation = FALSE /\ lastFailure = None /\ outcome = "none" /\ chatSurface = Surface

Repaired(f) == outcome = "completed" /\ lastFailure = f
CurrentRequest == request # None /\ request = latest /\ ~Repaired(request)
CanReserve == phase = "idle"

\* code: host/src/host.ts:1214
\* words: The host may see another latest qualifying failure or none (including busy or not shown).
ObserveReply(f) ==
  /\ f # latest /\ latest' = f
  /\ UNCHANGED <<main, request, requestedSeat, phase, via, cause, target, approved, reservation,
                 lastFailure, outcome, chatSurface>>

\* code: host/src/owner.ts:601
\* words: Replace the exact main session once; the existing callback does not bind to the replacement.
ReplaceMain(s) ==
  /\ main = FirstSeat /\ s # FirstSeat /\ main' = s
  /\ UNCHANGED <<latest, request, requestedSeat, phase, via, cause, target, approved, reservation,
                 lastFailure, outcome, chatSurface>>

\* code: host/src/host.ts:1242
\* words: A current unrepaired CTA reaches the host, captures main, then awaits provider lookup.
ClickCTA ==
  /\ CanReserve /\ request = None /\ latest # None /\ ~Repaired(latest)
  /\ request' = latest /\ requestedSeat' = main
  /\ UNCHANGED <<latest, main, phase, via, cause, target, approved, reservation, lastFailure, outcome, chatSurface>>

StartAttempt(source, f, seat) ==
  /\ phase' = "interactive" /\ via' = source /\ cause' = f /\ target' = seat /\ approved' = FALSE
  /\ reservation' = ~reservation
  /\ UNCHANGED <<latest, main, lastFailure, outcome, chatSurface>>

\* code: host/src/signin.ts:175
\* words: After lookup, recheck the exact unrepaired failure and atomically reserve the single slot.
ReserveCTA ==
  /\ CanReserve /\ CurrentRequest
  /\ StartAttempt("cta", request, requestedSeat) /\ request' = None /\ UNCHANGED requestedSeat

\* code: host/src/signin.ts:177
\* words: A delayed CTA is rejected when stale or already repaired, or while another attempt owns the slot.
RejectCTA ==
  /\ request # None /\ ~(CanReserve /\ CurrentRequest) /\ request' = None
  /\ UNCHANGED <<latest, main, requestedSeat, phase, via, cause, target, approved, reservation,
                 lastFailure, outcome, chatSurface>>

\* code: host/src/signin.ts:180
\* words: Explicit /login may reserve without a failure and may sign in again after a completed attempt.
\* Its provider lookup is collapsed to the point where this command contends with a delayed CTA.
ReserveSlash ==
  /\ CanReserve /\ StartAttempt("slash", latest, main)
  /\ UNCHANGED <<request, requestedSeat>>

Move(p) ==
  /\ phase' = p
  /\ UNCHANGED <<latest, main, request, requestedSeat, via, cause, target, approved, reservation,
                 lastFailure, outcome, chatSurface>>

\* code: host/src/signin.ts:236
\* words: A successful provider commit authorizes refresh even if Cancel arrived before the result.
PiApprove ==
  /\ phase \in {"interactive", "aborting"} /\ phase' = "before-main" /\ approved' = TRUE
  /\ UNCHANGED <<latest, main, request, requestedSeat, via, cause, target, reservation,
                 lastFailure, outcome, chatSurface>>

\* code: host/src/signin.ts:207
\* words: Pi reports a login failure; only the catalog is read before releasing the slot.
PiFail == phase = "interactive" /\ Move("failed-catalog")

\* code: host/src/signin.ts:321
\* words: Cancel aborts the interaction but cannot release the slot or cancel an already-finishing attempt.
Cancel == phase = "interactive" /\ Move("aborting")

\* code: host/src/signin.ts:226
\* words: A rejected Pi interaction after abort did not commit; only the catalog is refreshed.
PiSettlesAfterCancel == phase = "aborting" /\ Move("cancelled-catalog")

\* code: host/src/owner.ts:608
\* words: Dispatch refresh to the captured session, only if it is still exactly the current main.
RefreshMain == phase = "before-main" /\ target = main /\ Move("in-main")

\* code: host/src/owner.ts:609
\* words: Main refresh can advance to the catalog only after the second exact-session check.
ReadApprovedCatalog == phase = "in-main" /\ target = main /\ Move("approved-catalog")

Publish(result) ==
  /\ phase' = "idle" /\ lastFailure' = cause /\ outcome' = result
  /\ UNCHANGED <<latest, main, request, requestedSeat, via, cause, target, approved, reservation, chatSurface>>

\* code: host/src/signin.ts:229
\* words: Publish completion only after both refresh operations; the slot is now available again.
PublishCompleted == phase = "approved-catalog" /\ Publish("completed")

\* code: host/src/signin.ts:223
\* words: A changed main or failure of either approved refresh yields refresh-failed, never completed.
PublishRefreshFailed ==
  /\ \/ phase = "before-main" /\ target # main
     \/ phase \in {"in-main", "approved-catalog"}
  /\ Publish("refresh-failed")

\* code: host/src/signin.ts:227
\* words: Failed Pi login releases only after the best-effort catalog read settles.
PublishFailed == phase = "failed-catalog" /\ Publish("failed")

\* code: host/src/signin.ts:229
\* words: Publish cancellation once the aborted Pi interaction and catalog read have both settled.
PublishCancelled == phase = "cancelled-catalog" /\ Publish("cancelled")

Next ==
  \/ \E f \in MaybeFailure : ObserveReply(f)
  \/ \E s \in Seats : ReplaceMain(s)
  \/ ClickCTA \/ ReserveCTA \/ RejectCTA \/ ReserveSlash
  \/ PiApprove \/ PiFail \/ Cancel \/ PiSettlesAfterCancel
  \/ RefreshMain \/ ReadApprovedCatalog
  \/ PublishCompleted \/ PublishRefreshFailed \/ PublishFailed \/ PublishCancelled
Spec == Init /\ [][Next]_vars

\* Reservation parity is ghost state (the code uses a fresh attempt ID). It lets the step
\* property see a new reservation even when its source, failure, and main match the old one.
\* Approval is per attempt: reset on reservation, never inherited from a stored outcome.
ApprovalState ==
  /\ phase \in FinishingApproved => approved
  /\ phase \in {"interactive", "aborting"} \cup FinishingOther => ~approved
SurfacePreserved == chatSurface = Surface
Inv == TypeOK /\ ApprovalState /\ SurfacePreserved

\* These are step guarantees, not claims that an asynchronous provider will ever settle.
AuthorizedStart ==
  (reservation' # reservation \/ (phase' = "interactive" /\ phase # "interactive")) =>
    /\ phase = "idle" /\ phase' = "interactive" /\ reservation' # reservation /\ ~approved'
    /\ \/ via' = "slash"
       \/ /\ via' = "cta" /\ request # None /\ request = latest /\ ~Repaired(request)
          /\ cause' = request /\ target' = requestedSeat
SingleFlight ==
  phase # "idle" =>
    /\ UNCHANGED <<via, cause, target, reservation>>
    /\ (phase' = "idle" => phase \in FinishingApproved \cup FinishingOther)
ApprovedRefresh ==
  /\ (phase' = "before-main" /\ phase # "before-main") => phase \in {"interactive", "aborting"} /\ approved'
  /\ (approved' /\ ~approved) => phase \in {"interactive", "aborting"} /\ phase' = "before-main"
  /\ (phase' = "in-main" /\ phase # "in-main") => phase = "before-main" /\ approved /\ target = main
  /\ (phase' = "approved-catalog" /\ phase # "approved-catalog") => phase = "in-main" /\ approved /\ target = main
PublishedResult ==
  (phase # "idle" /\ phase' = "idle") =>
    /\ lastFailure' = cause
    /\ CASE outcome' = "completed" -> phase = "approved-catalog" /\ approved
         [] outcome' = "refresh-failed" -> phase \in FinishingApproved /\ approved
         [] outcome' = "failed" -> phase = "failed-catalog" /\ ~approved
         [] outcome' = "cancelled" -> phase = "cancelled-catalog" /\ ~approved
         [] OTHER -> FALSE
Safety == AuthorizedStart /\ SingleFlight /\ ApprovedRefresh /\ PublishedResult
StepSafety == [][Safety]_vars

LEMMA InitHolds == Init => Inv
  BY IdsOK, SMT DEF Init, Inv, TypeOK, ApprovalState, SurfacePreserved, Surface,
                    MaybeFailure, FinishingApproved, FinishingOther, Outcomes

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv' /\ [Safety]_vars
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ [Safety]_vars
  OBVIOUS
<1> USE DEF Inv, TypeOK, ApprovalState, SurfacePreserved, MaybeFailure,
             FinishingApproved, FinishingOther, Outcomes, Safety, AuthorizedStart,
             SingleFlight, ApprovedRefresh, PublishedResult, vars
<1>1. ASSUME NEW f \in MaybeFailure, ObserveReply(f) PROVE Inv' /\ [Safety]_vars
  BY <1>1, SMT DEF ObserveReply
<1>2. ASSUME NEW s \in Seats, ReplaceMain(s) PROVE Inv' /\ [Safety]_vars
  BY <1>2, SMT DEF ReplaceMain
<1>3. CASE ClickCTA
  BY <1>3, SMT DEF ClickCTA, CanReserve, Repaired
<1>4. CASE ReserveCTA
  BY <1>4, SMT DEF ReserveCTA, StartAttempt, CanReserve, CurrentRequest, Repaired
<1>5. CASE RejectCTA
  BY <1>5, SMT DEF RejectCTA, CanReserve, CurrentRequest, Repaired
<1>6. CASE ReserveSlash
  BY <1>6, SMT DEF ReserveSlash, StartAttempt, CanReserve
<1>7. CASE PiApprove
  BY <1>7, SMT DEF PiApprove
<1>8. CASE PiFail
  BY <1>8, SMT DEF PiFail, Move
<1>9. CASE Cancel
  BY <1>9, SMT DEF Cancel, Move
<1>10. CASE PiSettlesAfterCancel
  BY <1>10, SMT DEF PiSettlesAfterCancel, Move
<1>11. CASE RefreshMain
  BY <1>11, SMT DEF RefreshMain, Move
<1>12. CASE ReadApprovedCatalog
  BY <1>12, SMT DEF ReadApprovedCatalog, Move
<1>13. CASE PublishCompleted
  BY <1>13, SMT DEF PublishCompleted, Publish
<1>14. CASE PublishRefreshFailed
  BY <1>14, SMT DEF PublishRefreshFailed, Publish
<1>15. CASE PublishFailed
  BY <1>15, SMT DEF PublishFailed, Publish
<1>16. CASE PublishCancelled
  BY <1>16, SMT DEF PublishCancelled, Publish
<1>17. CASE UNCHANGED vars
  BY <1>17, SMT
<1> QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17 DEF Next

THEOREM RecoverySafety == Spec => ([]Inv /\ StepSafety)
  BY InitHolds, StepKeeps, PTL DEF Spec, StepSafety
=============================================================================
