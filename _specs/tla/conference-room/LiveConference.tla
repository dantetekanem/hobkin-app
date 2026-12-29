---- MODULE LiveConference ----
\* models: packages/hobkin/src/cli/conference-bridge.mjs
\* models: integrations/conference-room/tools.ts
\* models: integrations/conference-room/moderator.ts
\* models: integrations/conference-room/journal-domain.ts
\* models: integrations/conference-room/deliberation.ts
\* models: integrations/conference-room/proposal-validation.ts
\* words: Only requested outcomes create topics. Late outcomes and user guidance preserve active ballots, no vote opens on an unresolved correction or channel mismatch, mandatory repairs get one bounded extra revision, and invalidated decisions reopen within a bounded budget before completion.
EXTENDS Naturals, TLAPS

\* Abstract two specialist seats (representing the 3..10 panel), one non-voting
\* high-tier facilitator, one to three requested outcomes (production: up to 20),
\* bounded floor rounds (0..2), bounded revisions (1..2 normal, 3 = bounded +1
\* mandatory repair revision), bounded guidance reopens (0..1; production: 0..2),
\* and at most one counter-proposal cycle per topic after rejection.
\* Pausing and restarting from the same journal is stuttering. "settled"
\* includes explicitly blocked topics. One abstract peer represents the panel's
\* first ballots; settlement includes quorum with an absent ballot.
\* userLocked is always FALSE: durable agents are never locked against user messages.
VARIABLES requested, correction, blocked, stage, joined, topics, settled, motionStatus, motionRound, floorRounds,
          counterUsed, authorPending, ballots, staleSettled, voteStale, reopenCount,
          facilitatorVoted, userLocked, reportSent, activeTurns
vars == <<requested, correction, blocked, stage, joined, topics, settled, motionStatus, motionRound, floorRounds,
          counterUsed, authorPending, ballots, staleSettled, voteStale, reopenCount,
          facilitatorVoted, userLocked, reportSent, activeTurns>>

Init == /\ requested = 1 /\ correction = "none" /\ blocked = 0
        /\ stage = "inviting" /\ joined = 0 /\ topics = 0 /\ settled = 0
        /\ motionStatus = "none" /\ motionRound = 0 /\ floorRounds = 0
        /\ counterUsed = FALSE /\ authorPending = FALSE /\ ballots = 0
        /\ staleSettled = FALSE /\ voteStale = FALSE /\ reopenCount = 0
        /\ facilitatorVoted = FALSE /\ userLocked = FALSE
        /\ reportSent = FALSE /\ activeTurns = 0

\* User can always run an ordinary turn on a durable agent without any lock error.
\* code: packages/hobkin/src/cli/conference-bridge.mjs:154
UserTurn == /\ ~userLocked /\ stage \in {"inviting", "live", "completed", "cancelled"}
            /\ activeTurns < 2 /\ activeTurns' = activeTurns + 1
            /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, settled, motionStatus, motionRound,
                           floorRounds, counterUsed, authorPending, ballots, staleSettled, voteStale, reopenCount,
                           facilitatorVoted, userLocked, reportSent>>

\* code: packages/hobkin/src/cli/conference-bridge.mjs:154
TurnEnd == /\ activeTurns > 0 /\ activeTurns' = activeTurns - 1
           /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, settled, motionStatus, motionRound,
                          floorRounds, counterUsed, authorPending, ballots, staleSettled, voteStale, reopenCount,
                          facilitatorVoted, userLocked, reportSent>>

\* Each agent joins live via conference_room_join (openings hidden from peers); last join opens live room.
\* code: integrations/conference-room/tools.ts:80
AgentJoin == /\ stage = "inviting" /\ joined < 2
             /\ joined' = joined + 1
             /\ stage' = IF joined + 1 = 2 THEN "live" ELSE "inviting"
             /\ UNCHANGED <<requested, blocked, correction, topics, settled, motionStatus, motionRound, floorRounds,
                            counterUsed, authorPending, ballots, staleSettled, voteStale, reopenCount,
                            facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Before assignment the organizer must include the new G ID; after it,
\* append a topic in the same owner transaction, even mid-vote.
\* code: integrations/conference-room/journal-domain.ts:533
RequireOutcome == /\ stage \in {"inviting", "live"} /\ requested < 3
                  /\ requested' = requested + 1
                  /\ topics' = IF topics = 0 THEN 0 ELSE topics + 1
                  /\ UNCHANGED <<stage, joined, settled, blocked, correction,
                                 motionStatus, motionRound, floorRounds, counterUsed,
                                 authorPending, ballots, staleSettled, voteStale, reopenCount,
                                 facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Neutral high-tier facilitator builds the multi-topic agenda once all agents join.
\* code: integrations/conference-room/journal-domain.ts:601
FacilitatorOrganize == /\ stage = "live" /\ topics = 0
                       /\ topics' = requested
                       /\ UNCHANGED <<requested, blocked, correction, stage, joined, settled, motionStatus, motionRound,
                                      floorRounds, counterUsed, authorPending, ballots, staleSettled, voteStale, reopenCount,
                                      facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Topic owner (or counter-proposer after rejection) proposes via conference_room_propose.
\* code: integrations/conference-room/journal-domain.ts:319
AgentPropose == /\ stage = "live" /\ topics = requested /\ settled < topics /\ motionStatus = "none"
                /\ motionStatus' = "open" /\ motionRound' = 1 /\ floorRounds' = 0
                /\ authorPending' = TRUE /\ ballots' = 0
                /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, settled, counterUsed,
                               staleSettled, voteStale, reopenCount,
                               facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Facilitator opens a bounded peer-to-peer floor round (clash, pressure-test, or counter pitch).
\* code: integrations/conference-room/journal-domain.ts:620
FacilitatorOpenFloor == /\ stage = "live" /\ motionStatus = "open" /\ floorRounds < 2
                        /\ floorRounds' = floorRounds + 1 /\ authorPending' = TRUE
                        /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, settled, motionStatus,
                                       motionRound, counterUsed, ballots, staleSettled, voteStale, reopenCount,
                                       facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Peer corrections admit a direct rebuttal. A concession by the author
\* or a Facilitator incomplete flag cannot be discharged by a defense.
\* code: integrations/conference-room/deliberation.ts:111
FlagCorrection == /\ stage = "live" /\ motionStatus = "open"
                  /\ correction \in {"none", "peer"} /\ correction' \in {"peer", "revise"}
                  /\ authorPending' = TRUE
                  /\ UNCHANGED <<requested, blocked, stage, joined, topics, settled,
                                 motionStatus, motionRound, floorRounds, counterUsed,
                                 ballots, staleSettled, voteStale, reopenCount,
                                 facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Live user guidance invalidates an open motion (e.g. channel switch); defense alone cannot clear it.
\* code: integrations/conference-room/journal-domain.ts:548
UserGuideInvalidateOpen == /\ stage = "live" /\ motionStatus = "open" /\ correction # "guidance"
                           /\ correction' = "guidance" /\ authorPending' = TRUE
                           /\ UNCHANGED <<requested, blocked, stage, joined, topics, settled,
                                          motionStatus, motionRound, floorRounds, counterUsed,
                                          ballots, staleSettled, voteStale, reopenCount,
                                          facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Live user guidance arriving mid-vote preserves the active ballot and marks the pending outcome stale.
\* code: integrations/conference-room/journal-domain.ts:548
UserGuideMidVote == /\ stage = "live" /\ motionStatus = "voting" /\ ~voteStale
                    /\ voteStale' = TRUE
                    /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, settled,
                                   motionStatus, motionRound, floorRounds, counterUsed,
                                   authorPending, ballots, staleSettled, reopenCount,
                                   facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Live user guidance invalidates an already-settled decision without locking agents or mutating ballots.
\* code: integrations/conference-room/journal-domain.ts:548
UserGuideInvalidateSettled == /\ stage = "live" /\ settled > blocked /\ ~staleSettled
                              /\ staleSettled' = TRUE
                              /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, settled,
                                             motionStatus, motionRound, floorRounds, counterUsed,
                                             authorPending, ballots, voteStale, reopenCount,
                                             facilitatorVoted, userLocked, reportSent, activeTurns>>

\* No repair: withdraw the proposal and report an unresolved outcome, never an approval.
\* code: integrations/conference-room/journal-domain.ts:679
BlockUncorrected == /\ stage = "live" /\ motionStatus = "open" /\ correction # "none"
                    /\ settled' = settled + 1 /\ blocked' = blocked + 1
                    /\ motionStatus' = "none" /\ motionRound' = 0 /\ floorRounds' = 0
                    /\ correction' = "none" /\ counterUsed' = FALSE /\ authorPending' = FALSE
                    /\ UNCHANGED <<stage, joined, topics, requested, ballots,
                                   staleSettled, voteStale, reopenCount,
                                   facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Author stands firm and defends the open proposal via conference_room_say; cannot discharge mandatory revisions.
\* code: integrations/conference-room/tools.ts:101
AuthorDefend == /\ stage = "live" /\ motionStatus = "open" /\ authorPending
                /\ correction \notin {"revise", "guidance"} /\ authorPending' = FALSE
                /\ correction' = "none"
                /\ UNCHANGED <<requested, blocked, stage, joined, topics, settled, motionStatus, motionRound,
                               floorRounds, counterUsed, ballots, staleSettled, voteStale, reopenCount,
                               facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Author revises wording within the configured ordinary revision budget; peers challenge the revised wording.
\* code: integrations/conference-room/journal-domain.ts:319
AuthorRevise == /\ stage = "live" /\ motionStatus = "open" /\ authorPending /\ motionRound = 1
                /\ motionRound' = 2 /\ authorPending' = TRUE
                /\ correction' = "none"
                /\ UNCHANGED <<requested, blocked, stage, joined, topics, settled, motionStatus, floorRounds,
                               counterUsed, ballots, staleSettled, voteStale, reopenCount,
                               facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Author uses the single bounded +1 repair revision when a mandatory correction arrives after ordinary revisions.
\* code: integrations/conference-room/journal-domain.ts:330
AuthorRepair == /\ stage = "live" /\ motionStatus = "open" /\ authorPending /\ motionRound = 2
                /\ correction \in {"revise", "guidance"}
                /\ motionRound' = 3 /\ authorPending' = TRUE
                /\ correction' = "none"
                /\ UNCHANGED <<requested, blocked, stage, joined, topics, settled, motionStatus, floorRounds,
                               counterUsed, ballots, staleSettled, voteStale, reopenCount,
                               facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Facilitator opens voting (never votes itself, never opens on an unresolved correction or channel mismatch).
\* code: integrations/conference-room/journal-domain.ts:664
FacilitatorCallVote == /\ stage = "live" /\ motionStatus = "open" /\ correction = "none"
                       /\ motionStatus' = "voting" /\ authorPending' = FALSE /\ ballots' = 0
                       /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, settled, motionRound,
                                      floorRounds, counterUsed, staleSettled, voteStale, reopenCount,
                                      facilitatorVoted, userLocked, reportSent, activeTurns>>

\* First specialist casts a secret ballot via conference_room_vote.
\* code: integrations/conference-room/journal-domain.ts:336
AgentVoteNext == /\ stage = "live" /\ motionStatus = "voting" /\ ballots = 0
                 /\ ballots' = 1
                 /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, settled, motionStatus, motionRound,
                                floorRounds, counterUsed, authorPending, staleSettled, voteStale, reopenCount,
                                facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Final ballot settles the topic; mid-vote user guidance propagates to staleSettled once the ballot closes.
\* code: integrations/conference-room/journal-domain.ts:342
AgentVoteSettle == /\ stage = "live" /\ motionStatus = "voting" /\ ballots = 1
                   /\ ballots' = 0 /\ motionStatus' = "none" /\ motionRound' = 0
                   /\ floorRounds' = 0 /\ counterUsed' = FALSE /\ settled' = settled + 1
                   /\ staleSettled' = (staleSettled \/ voteStale) /\ voteStale' = FALSE
                   /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, authorPending, reopenCount,
                                  facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Final ballot rejected the primary proposal and Facilitator reopens the topic once for a counter-proposal.
\* code: integrations/conference-room/journal-domain.ts:629
FacilitatorReopenCounter == /\ stage = "live" /\ motionStatus = "voting" /\ ballots = 1 /\ ~counterUsed
                            /\ ballots' = 0 /\ motionStatus' = "none" /\ motionRound' = 0
                            /\ floorRounds' = 0 /\ counterUsed' = TRUE /\ voteStale' = FALSE
                            /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, settled, authorPending,
                                           staleSettled, reopenCount,
                                           facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Facilitator reopens a settled decision invalidated by newer user guidance within the bounded reopen budget,
\* never while an active proposal or ballot is in flight.
\* code: integrations/conference-room/journal-domain.ts:643
FacilitatorReopenGuidance == /\ stage = "live" /\ motionStatus = "none"
                             /\ staleSettled /\ settled > blocked /\ reopenCount < 1
                             /\ settled' = settled - 1 /\ reopenCount' = reopenCount + 1
                             /\ staleSettled' = FALSE
                             /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, motionStatus,
                                            motionRound, floorRounds, counterUsed, authorPending, ballots, voteStale,
                                            facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Facilitator compiles the closing brief once every topic is settled and no invalidated decision still has reopen budget.
\* code: integrations/conference-room/journal-domain.ts:706
FacilitatorReport == /\ stage = "live" /\ topics = requested /\ settled = topics /\ motionStatus = "none"
                     /\ (~staleSettled \/ reopenCount = 1)
                     /\ stage' = "completed"
                     /\ UNCHANGED <<requested, blocked, correction, joined, topics, settled, motionStatus, motionRound,
                                    floorRounds, counterUsed, authorPending, ballots, staleSettled, voteStale, reopenCount,
                                    facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Native Reports writer receives one handoff after completion.
\* code: packages/hobkin/src/cli/conference-bridge.mjs:237
PublishReport == /\ stage = "completed" /\ ~reportSent
                 /\ reportSent' = TRUE
                 /\ UNCHANGED <<requested, blocked, correction, stage, joined, topics, settled, motionStatus, motionRound,
                                floorRounds, counterUsed, authorPending, ballots, staleSettled, voteStale, reopenCount,
                                facilitatorVoted, userLocked, activeTurns>>

\* Owner Stop cancels immediately without ever locking agents.
\* code: integrations/conference-room/journal-domain.ts:507
Cancel == /\ stage \in {"inviting", "live"}
          /\ stage' = "cancelled" /\ motionStatus' = "none" /\ motionRound' = 0
          /\ floorRounds' = 0 /\ counterUsed' = FALSE /\ authorPending' = FALSE /\ ballots' = 0
          /\ correction' = "none" /\ staleSettled' = FALSE /\ voteStale' = FALSE
          /\ UNCHANGED <<requested, blocked, joined, topics, settled, reopenCount,
                         facilitatorVoted, userLocked, reportSent, activeTurns>>

Next == UserTurn \/ TurnEnd \/ AgentJoin \/ RequireOutcome \/ FacilitatorOrganize \/ AgentPropose
        \/ FlagCorrection \/ UserGuideInvalidateOpen \/ UserGuideMidVote \/ UserGuideInvalidateSettled
        \/ BlockUncorrected
        \/ FacilitatorOpenFloor \/ AuthorDefend \/ AuthorRevise \/ AuthorRepair \/ FacilitatorCallVote
        \/ AgentVoteNext \/ AgentVoteSettle \/ FacilitatorReopenCounter \/ FacilitatorReopenGuidance
        \/ FacilitatorReport \/ PublishReport \/ Cancel

Spec == Init /\ [][Next]_vars

TypeOK == /\ stage \in {"inviting", "live", "completed", "cancelled"}
          /\ joined \in 0..2 /\ topics \in 0..3 /\ settled \in 0..3
          /\ requested \in 1..3 /\ blocked \in 0..3
          /\ correction \in {"none", "peer", "revise", "guidance"}
          /\ motionStatus \in {"none", "open", "voting"}
          /\ motionRound \in 0..3 /\ floorRounds \in 0..2
          /\ counterUsed \in BOOLEAN /\ authorPending \in BOOLEAN
          /\ ballots \in 0..2 /\ staleSettled \in BOOLEAN /\ voteStale \in BOOLEAN
          /\ reopenCount \in 0..1
          /\ facilitatorVoted \in BOOLEAN /\ userLocked \in BOOLEAN
          /\ reportSent \in BOOLEAN /\ activeTurns \in 0..2

Safety == /\ ~userLocked
          /\ ~facilitatorVoted
          /\ blocked <= settled /\ settled <= topics
          /\ (topics = 0 \/ topics = requested)
          /\ (correction # "none" => motionStatus = "open" /\ authorPending)
          /\ (voteStale => motionStatus = "voting")
          /\ (staleSettled => stage \in {"live", "completed"} /\ settled > blocked)
          /\ (stage = "inviting" => joined < 2 /\ topics = 0 /\ settled = 0 /\ motionStatus = "none" /\ ~counterUsed /\ ~reportSent /\ ~staleSettled /\ ~voteStale /\ reopenCount = 0)
          /\ (stage = "live" => joined = 2 /\ ~reportSent)
          /\ (motionStatus = "none" => motionRound = 0 /\ floorRounds = 0 /\ ballots = 0 /\ ~authorPending /\ ~voteStale)
          /\ (motionStatus = "open" => stage = "live" /\ topics = requested /\ settled < topics /\ motionRound \in 1..3 /\ floorRounds \in 0..2 /\ ballots = 0 /\ ~voteStale)
          /\ (motionStatus = "voting" => stage = "live" /\ topics = requested /\ settled < topics /\ motionRound \in 1..3 /\ floorRounds \in 0..2 /\ ballots < 2 /\ ~authorPending)
          /\ (counterUsed => stage = "live" /\ topics = requested /\ settled < topics)
          /\ (stage = "completed" => joined = 2 /\ topics = requested /\ settled = topics /\ motionStatus = "none" /\ ~counterUsed /\ (~staleSettled \/ reopenCount = 1))
          /\ (stage = "cancelled" => motionStatus = "none" /\ ~counterUsed /\ ~staleSettled /\ ~voteStale)
          /\ (reportSent => stage = "completed")

Inv == TypeOK /\ Safety

THEOREM Safe == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Safety
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ UserTurn => Inv' BY SMT DEF Inv, TypeOK, Safety, UserTurn
  <2>2. Inv /\ TurnEnd => Inv' BY SMT DEF Inv, TypeOK, Safety, TurnEnd
  <2>3. Inv /\ AgentJoin => Inv' BY SMT DEF Inv, TypeOK, Safety, AgentJoin
  <2>4. Inv /\ FacilitatorOrganize => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorOrganize
  <2>5. Inv /\ AgentPropose => Inv' BY SMT DEF Inv, TypeOK, Safety, AgentPropose
  <2>6. Inv /\ FacilitatorOpenFloor => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorOpenFloor
  <2>7. Inv /\ AuthorDefend => Inv' BY SMT DEF Inv, TypeOK, Safety, AuthorDefend
  <2>8. Inv /\ AuthorRevise => Inv' BY SMT DEF Inv, TypeOK, Safety, AuthorRevise
  <2>9. Inv /\ AuthorRepair => Inv' BY SMT DEF Inv, TypeOK, Safety, AuthorRepair
  <2>10. Inv /\ FacilitatorCallVote => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorCallVote
  <2>11. Inv /\ AgentVoteNext => Inv' BY SMT DEF Inv, TypeOK, Safety, AgentVoteNext
  <2>12. Inv /\ AgentVoteSettle => Inv' BY SMT DEF Inv, TypeOK, Safety, AgentVoteSettle
  <2>13. Inv /\ FacilitatorReopenCounter => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorReopenCounter
  <2>14. Inv /\ FacilitatorReopenGuidance => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorReopenGuidance
  <2>15. Inv /\ FacilitatorReport => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorReport
  <2>16. Inv /\ PublishReport => Inv' BY SMT DEF Inv, TypeOK, Safety, PublishReport
  <2>17. Inv /\ Cancel => Inv' BY SMT DEF Inv, TypeOK, Safety, Cancel
  <2>18. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, Safety
  <2>19. Inv /\ RequireOutcome => Inv' BY SMT DEF Inv, TypeOK, Safety, RequireOutcome
  <2>20. Inv /\ FlagCorrection => Inv' BY SMT DEF Inv, TypeOK, Safety, FlagCorrection
  <2>21. Inv /\ UserGuideInvalidateOpen => Inv' BY SMT DEF Inv, TypeOK, Safety, UserGuideInvalidateOpen
  <2>22. Inv /\ UserGuideMidVote => Inv' BY SMT DEF Inv, TypeOK, Safety, UserGuideMidVote
  <2>23. Inv /\ UserGuideInvalidateSettled => Inv' BY SMT DEF Inv, TypeOK, Safety, UserGuideInvalidateSettled
  <2>24. Inv /\ BlockUncorrected => Inv' BY SMT DEF Inv, TypeOK, Safety, BlockUncorrected
  <2>25. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11, <2>12, <2>13, <2>14, <2>15, <2>16, <2>17, <2>18, <2>19, <2>20, <2>21, <2>22, <2>23, <2>24 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
