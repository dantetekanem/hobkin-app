---- MODULE LiveConference ----
\* models: packages/hobkin/src/cli/conference-bridge.mjs
\* models: integrations/conference-room/tools.ts
\* models: integrations/conference-room/moderator.ts
\* models: integrations/conference-room/journal-domain.ts
\* words: Interactive durable agents join live with full tools and no read-only lock; a non-voting high-tier facilitator organizes bounded multi-topic debate and triggers one report.
EXTENDS Naturals, TLAPS

\* Abstract two specialist seats (representing the 3..10 panel), one non-voting
\* high-tier facilitator, two topics, and bounded defense rounds (max 2 motions per topic).
\* userLock is always FALSE: durable agents are never locked against user messages.
VARIABLES stage, joined, topics, settled, motionStatus, motionRound,
          ballots, facilitatorVoted, userLocked, reportSent, activeTurns
vars == <<stage, joined, topics, settled, motionStatus, motionRound,
          ballots, facilitatorVoted, userLocked, reportSent, activeTurns>>

Init == /\ stage = "inviting" /\ joined = 0 /\ topics = 0 /\ settled = 0
        /\ motionStatus = "none" /\ motionRound = 0 /\ ballots = 0
        /\ facilitatorVoted = FALSE /\ userLocked = FALSE
        /\ reportSent = FALSE /\ activeTurns = 0

\* User can always run an ordinary turn on a durable agent without any lock error.
\* code: packages/hobkin/src/cli/conference-bridge.mjs:140
UserTurn == /\ ~userLocked /\ stage \in {"inviting", "live", "completed", "cancelled"}
            /\ activeTurns < 2 /\ activeTurns' = activeTurns + 1
            /\ UNCHANGED <<stage, joined, topics, settled, motionStatus, motionRound,
                           ballots, facilitatorVoted, userLocked, reportSent>>

\* code: packages/hobkin/src/cli/conference-bridge.mjs:140
TurnEnd == /\ activeTurns > 0 /\ activeTurns' = activeTurns - 1
           /\ UNCHANGED <<stage, joined, topics, settled, motionStatus, motionRound,
                          ballots, facilitatorVoted, userLocked, reportSent>>

\* Each agent joins live via conference_room_join (no silent barrier); last join opens live room.
\* code: integrations/conference-room/tools.ts:60
AgentJoin == /\ stage = "inviting" /\ joined < 2
             /\ joined' = joined + 1
             /\ stage' = IF joined + 1 = 2 THEN "live" ELSE "inviting"
             /\ UNCHANGED <<topics, settled, motionStatus, motionRound,
                            ballots, facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Neutral high-tier facilitator builds the multi-topic agenda once all agents join.
\* code: integrations/conference-room/moderator.ts:164
FacilitatorOrganize == /\ stage = "live" /\ topics = 0
                       /\ topics' = 2
                       /\ UNCHANGED <<stage, joined, settled, motionStatus, motionRound,
                                      ballots, facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Topic owner proposes via conference_room_propose.
\* code: integrations/conference-room/tools.ts:96
AgentPropose == /\ stage = "live" /\ topics = 2 /\ settled < topics /\ motionStatus = "none"
                /\ motionStatus' = "open" /\ motionRound' = 1 /\ ballots' = 0
                /\ UNCHANGED <<stage, joined, topics, settled, facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Author may revise wording at most once (round 1 -> 2), preventing debate loops.
\* code: integrations/conference-room/tools.ts:96
AuthorRevise == /\ stage = "live" /\ motionStatus = "open" /\ motionRound = 1
                /\ motionRound' = 2
                /\ UNCHANGED <<stage, joined, topics, settled, motionStatus,
                               ballots, facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Facilitator opens voting (never votes itself).
\* code: integrations/conference-room/moderator.ts:182
FacilitatorCallVote == /\ stage = "live" /\ motionStatus = "open"
                       /\ motionStatus' = "voting" /\ ballots' = 0
                       /\ UNCHANGED <<stage, joined, topics, settled, motionRound,
                                      facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Specialists cast ballots via conference_room_vote; last ballot settles the topic.
\* code: integrations/conference-room/tools.ts:109
AgentVote == /\ stage = "live" /\ motionStatus = "voting" /\ ballots < 2
             /\ IF ballots + 1 = 2 THEN
                  /\ ballots' = 0 /\ motionStatus' = "none" /\ motionRound' = 0
                  /\ settled' = settled + 1
                ELSE
                  /\ ballots' = ballots + 1
                  /\ UNCHANGED <<motionStatus, motionRound, settled>>
             /\ UNCHANGED <<stage, joined, topics, facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Facilitator compiles the decision brief once every topic is settled.
\* code: integrations/conference-room/moderator.ts:233
FacilitatorReport == /\ stage = "live" /\ topics = 2 /\ settled = topics /\ motionStatus = "none"
                     /\ stage' = "completed"
                     /\ UNCHANGED <<joined, topics, settled, motionStatus, motionRound,
                                    ballots, facilitatorVoted, userLocked, reportSent, activeTurns>>

\* Native Reports writer receives one handoff after completion.
\* code: packages/hobkin/src/cli/conference-bridge.mjs:188
PublishReport == /\ stage = "completed" /\ ~reportSent
                 /\ reportSent' = TRUE
                 /\ UNCHANGED <<stage, joined, topics, settled, motionStatus, motionRound,
                                ballots, facilitatorVoted, userLocked, activeTurns>>

\* Owner Stop cancels immediately without ever locking agents.
\* code: integrations/conference-room/journal-domain.ts:409
Cancel == /\ stage \in {"inviting", "live"}
          /\ stage' = "cancelled" /\ motionStatus' = "none" /\ motionRound' = 0 /\ ballots' = 0
          /\ UNCHANGED <<joined, topics, settled, facilitatorVoted, userLocked, reportSent, activeTurns>>

Next == UserTurn \/ TurnEnd \/ AgentJoin \/ FacilitatorOrganize \/ AgentPropose
        \/ AuthorRevise \/ FacilitatorCallVote \/ AgentVote \/ FacilitatorReport
        \/ PublishReport \/ Cancel

Spec == Init /\ [][Next]_vars

TypeOK == /\ stage \in {"inviting", "live", "completed", "cancelled"}
          /\ joined \in 0..2 /\ topics \in {0, 2} /\ settled \in 0..2
          /\ motionStatus \in {"none", "open", "voting"}
          /\ motionRound \in 0..2 /\ ballots \in 0..2
          /\ facilitatorVoted \in BOOLEAN /\ userLocked \in BOOLEAN
          /\ reportSent \in BOOLEAN /\ activeTurns \in 0..2

Safety == /\ ~userLocked
          /\ ~facilitatorVoted
          /\ settled <= topics
          /\ (stage = "inviting" => joined < 2 /\ topics = 0 /\ settled = 0 /\ motionStatus = "none" /\ ~reportSent)
          /\ (stage = "live" => joined = 2 /\ ~reportSent)
          /\ (motionStatus = "none" => motionRound = 0 /\ ballots = 0)
          /\ (motionStatus = "open" => stage = "live" /\ topics = 2 /\ settled < topics /\ motionRound \in 1..2 /\ ballots = 0)
          /\ (motionStatus = "voting" => stage = "live" /\ topics = 2 /\ settled < topics /\ motionRound \in 1..2 /\ ballots < 2)
          /\ (stage = "completed" => joined = 2 /\ topics = 2 /\ settled = topics /\ motionStatus = "none")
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
  <2>6. Inv /\ AuthorRevise => Inv' BY SMT DEF Inv, TypeOK, Safety, AuthorRevise
  <2>7. Inv /\ FacilitatorCallVote => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorCallVote
  <2>8. Inv /\ AgentVote => Inv' BY SMT DEF Inv, TypeOK, Safety, AgentVote
  <2>9. Inv /\ FacilitatorReport => Inv' BY SMT DEF Inv, TypeOK, Safety, FacilitatorReport
  <2>10. Inv /\ PublishReport => Inv' BY SMT DEF Inv, TypeOK, Safety, PublishReport
  <2>11. Inv /\ Cancel => Inv' BY SMT DEF Inv, TypeOK, Safety, Cancel
  <2>12. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, Safety
  <2>13. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11, <2>12 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
