---- MODULE LiveConference ----
\* models: packages/hobkin/src/cli/conference-bridge.mjs
\* models: integrations/conference-room/tools.ts
\* models: integrations/conference-room/moderator.ts
\* models: integrations/conference-room/journal-domain.ts
\* words: Interactive durable agents join live with full tools and no read-only lock; a non-voting high-tier facilitator moderates bounded peer floor rounds, author defense or revisions, and at most one counter-proposal after rejection before triggering one report.
EXTENDS Naturals, TLAPS

\* Abstract two specialist seats (representing the 3..10 panel), one non-voting
\* high-tier facilitator, two topics, bounded floor rounds (0..2), bounded revisions
\* (1..2 per track), and at most one counter-proposal cycle per topic after rejection.
\* userLocked is always FALSE: durable agents are never locked against user messages.
VARIABLES stage, joined, topics, settled, motionStatus, motionRound, floorRounds,
          counterUsed, authorPending, ballots, facilitatorVoted, userLocked,
          reportSent, activeTurns
vars == <<stage, joined, topics, settled, motionStatus, motionRound, floorRounds,
          counterUsed, authorPending, ballots, facilitatorVoted, userLocked,
          reportSent, activeTurns>>

Init == /\ stage = "inviting" /\ joined = 0 /\ topics = 0 /\ settled = 0
        /\ motionStatus = "none" /\ motionRound = 0 /\ floorRounds = 0
        /\ counterUsed = FALSE /\ authorPending = FALSE /\ ballots = 0
        /\ facilitatorVoted = FALSE /\ userLocked = FALSE
        /\ reportSent = FALSE /\ activeTurns = 0

\* User can always run an ordinary turn on a durable agent without any lock error.
\* code: packages/hobkin/src/cli/conference-bridge.mjs:154
UserTurn == /\ ~userLocked /\ stage \in {"inviting", "live", "completed", "cancelled"}
            /\ activeTurns < 2 /\ activeTurns' = activeTurns + 1
            /\ UNCHANGED <<stage, joined, topics, settled, motionStatus, motionRound,
                           floorRounds, counterUsed, authorPending, ballots,
                           facilitatorVoted, userLocked, reportSent>>

\* code: packages/hobkin/src/cli/conference-bridge.mjs:154
TurnEnd == /\ activeTurns > 0 /\ activeTurns' = activeTurns - 1
           /\ UNCHANGED <<stage, joined, topics, settled, motionStatus, motionRound,
                          floorRounds, counterUsed, authorPending, ballots,
                          facilitatorVoted, userLocked, reportSent>>

\* Each agent joins live via conference_room_join (no silent barrier); last join opens live room.
\* code: integrations/conference-room/tools.ts:63
AgentJoin == /\ stage = "inviting" /\ joined < 2
             /\ joined' = joined + 1
             /\ stage' = IF joined + 1 = 2 THEN "live" ELSE "inviting"
             /\ UNCHANGED <<topics, settled, motionStatus, motionRound, floorRounds,
                            counterUsed, authorPending, ballots, facilitatorVoted,
                            userLocked, reportSent, activeTurns>>

\* Neutral high-tier facilitator builds the multi-topic agenda once all agents join.
\* code: integrations/conference-room/moderator.ts:220
FacilitatorOrganize == /\ stage = "live" /\ topics = 0
                       /\ topics' = 2
                       /\ UNCHANGED <<stage, joined, settled, motionStatus, motionRound,
                                      floorRounds, counterUsed, authorPending, ballots,
                                      facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Topic owner (or counter-proposer after rejection) proposes via conference_room_propose.
\* code: integrations/conference-room/tools.ts:102
AgentPropose == /\ stage = "live" /\ topics = 2 /\ settled < topics /\ motionStatus = "none"
                /\ motionStatus' = "open" /\ motionRound' = 1 /\ floorRounds' = 0
                /\ authorPending' = TRUE /\ ballots' = 0
                /\ UNCHANGED <<stage, joined, topics, settled, counterUsed,
                               facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Facilitator opens a bounded peer-to-peer floor round (clash, pressure-test, or counter pitch).
\* code: integrations/conference-room/journal-domain.ts:538
FacilitatorOpenFloor == /\ stage = "live" /\ motionStatus = "open" /\ floorRounds < 2
                        /\ floorRounds' = floorRounds + 1 /\ authorPending' = TRUE
                        /\ UNCHANGED <<stage, joined, topics, settled, motionStatus,
                                       motionRound, counterUsed, ballots,
                                       facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Author stands firm and defends the open proposal via conference_room_say without auto-closing debate.
\* code: integrations/conference-room/tools.ts:81
AuthorDefend == /\ stage = "live" /\ motionStatus = "open" /\ authorPending
                /\ authorPending' = FALSE
                /\ UNCHANGED <<stage, joined, topics, settled, motionStatus, motionRound,
                               floorRounds, counterUsed, ballots, facilitatorVoted,
                               userLocked, reportSent, activeTurns>>

\* Author revises wording within the configured revision budget; peers challenge the revised wording.
\* code: integrations/conference-room/tools.ts:102
AuthorRevise == /\ stage = "live" /\ motionStatus = "open" /\ authorPending /\ motionRound = 1
                /\ motionRound' = 2 /\ authorPending' = TRUE
                /\ UNCHANGED <<stage, joined, topics, settled, motionStatus, floorRounds,
                               counterUsed, ballots, facilitatorVoted, userLocked,
                               reportSent, activeTurns>>

\* Facilitator opens voting (never votes itself).
\* code: integrations/conference-room/journal-domain.ts:561
FacilitatorCallVote == /\ stage = "live" /\ motionStatus = "open"
                       /\ motionStatus' = "voting" /\ authorPending' = FALSE /\ ballots' = 0
                       /\ UNCHANGED <<stage, joined, topics, settled, motionRound,
                                      floorRounds, counterUsed, facilitatorVoted,
                                      userLocked, reportSent, activeTurns>>

\* First specialist casts a secret ballot via conference_room_vote.
\* code: integrations/conference-room/tools.ts:116
AgentVoteNext == /\ stage = "live" /\ motionStatus = "voting" /\ ballots = 0
                 /\ ballots' = 1
                 /\ UNCHANGED <<stage, joined, topics, settled, motionStatus, motionRound,
                                floorRounds, counterUsed, authorPending, facilitatorVoted,
                                userLocked, reportSent, activeTurns>>

\* Final ballot settles the topic (approved, or rejected with no counter-proposal remaining).
\* code: integrations/conference-room/tools.ts:116
AgentVoteSettle == /\ stage = "live" /\ motionStatus = "voting" /\ ballots = 1
                   /\ ballots' = 0 /\ motionStatus' = "none" /\ motionRound' = 0
                   /\ floorRounds' = 0 /\ counterUsed' = FALSE /\ settled' = settled + 1
                   /\ UNCHANGED <<stage, joined, topics, authorPending, facilitatorVoted,
                                  userLocked, reportSent, activeTurns>>

\* Final ballot rejected the primary proposal and Facilitator reopens the topic once for a counter-proposal.
\* code: integrations/conference-room/journal-domain.ts:547
FacilitatorReopenCounter == /\ stage = "live" /\ motionStatus = "voting" /\ ballots = 1 /\ ~counterUsed
                            /\ ballots' = 0 /\ motionStatus' = "none" /\ motionRound' = 0
                            /\ floorRounds' = 0 /\ counterUsed' = TRUE
                            /\ UNCHANGED <<stage, joined, topics, settled, authorPending,
                                           facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Facilitator compiles the closing brief once every topic is settled.
\* code: integrations/conference-room/journal-domain.ts:591
FacilitatorReport == /\ stage = "live" /\ topics = 2 /\ settled = topics /\ motionStatus = "none"
                     /\ stage' = "completed"
                     /\ UNCHANGED <<joined, topics, settled, motionStatus, motionRound,
                                    floorRounds, counterUsed, authorPending, ballots,
                                    facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Native Reports writer receives one handoff after completion.
\* code: packages/hobkin/src/cli/conference-bridge.mjs:237
PublishReport == /\ stage = "completed" /\ ~reportSent
                 /\ reportSent' = TRUE
                 /\ UNCHANGED <<stage, joined, topics, settled, motionStatus, motionRound,
                                floorRounds, counterUsed, authorPending, ballots,
                                facilitatorVoted, userLocked, activeTurns>>

\* Owner Stop cancels immediately without ever locking agents.
\* code: integrations/conference-room/journal-domain.ts:450
Cancel == /\ stage \in {"inviting", "live"}
          /\ stage' = "cancelled" /\ motionStatus' = "none" /\ motionRound' = 0
          /\ floorRounds' = 0 /\ counterUsed' = FALSE /\ authorPending' = FALSE /\ ballots' = 0
          /\ UNCHANGED <<joined, topics, settled, facilitatorVoted, userLocked,
                         reportSent, activeTurns>>

Next == UserTurn \/ TurnEnd \/ AgentJoin \/ FacilitatorOrganize \/ AgentPropose
        \/ FacilitatorOpenFloor \/ AuthorDefend \/ AuthorRevise \/ FacilitatorCallVote
        \/ AgentVoteNext \/ AgentVoteSettle \/ FacilitatorReopenCounter
        \/ FacilitatorReport \/ PublishReport \/ Cancel

Spec == Init /\ [][Next]_vars

TypeOK == /\ stage \in {"inviting", "live", "completed", "cancelled"}
          /\ joined \in 0..2 /\ topics \in {0, 2} /\ settled \in 0..2
          /\ motionStatus \in {"none", "open", "voting"}
          /\ motionRound \in 0..2 /\ floorRounds \in 0..2
          /\ counterUsed \in BOOLEAN /\ authorPending \in BOOLEAN
          /\ ballots \in 0..2 /\ facilitatorVoted \in BOOLEAN /\ userLocked \in BOOLEAN
          /\ reportSent \in BOOLEAN /\ activeTurns \in 0..2

Safety == /\ ~userLocked
          /\ ~facilitatorVoted
          /\ settled <= topics
          /\ (stage = "inviting" => joined < 2 /\ topics = 0 /\ settled = 0 /\ motionStatus = "none" /\ ~counterUsed /\ ~reportSent)
          /\ (stage = "live" => joined = 2 /\ ~reportSent)
          /\ (motionStatus = "none" => motionRound = 0 /\ floorRounds = 0 /\ ballots = 0 /\ ~authorPending)
          /\ (motionStatus = "open" => stage = "live" /\ topics = 2 /\ settled < topics /\ motionRound \in 1..2 /\ floorRounds \in 0..2 /\ ballots = 0)
          /\ (motionStatus = "voting" => stage = "live" /\ topics = 2 /\ settled < topics /\ motionRound \in 1..2 /\ floorRounds \in 0..2 /\ ballots < 2 /\ ~authorPending)
          /\ (counterUsed => stage = "live" /\ topics = 2 /\ settled < topics)
          /\ (stage = "completed" => joined = 2 /\ topics = 2 /\ settled = topics /\ motionStatus = "none" /\ ~counterUsed)
          /\ (stage = "cancelled" => motionStatus = "none" /\ ~counterUsed)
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
  <2>9. Inv /\ FacilitatorCallVote => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorCallVote
  <2>10. Inv /\ AgentVoteNext => Inv' BY SMT DEF Inv, TypeOK, Safety, AgentVoteNext
  <2>11. Inv /\ AgentVoteSettle => Inv' BY SMT DEF Inv, TypeOK, Safety, AgentVoteSettle
  <2>12. Inv /\ FacilitatorReopenCounter => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorReopenCounter
  <2>13. Inv /\ FacilitatorReport => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorReport
  <2>14. Inv /\ PublishReport => Inv' BY SMT DEF Inv, TypeOK, Safety, PublishReport
  <2>15. Inv /\ Cancel => Inv' BY SMT DEF Inv, TypeOK, Safety, Cancel
  <2>16. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, Safety
  <2>17. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11, <2>12, <2>13, <2>14, <2>15, <2>16 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
