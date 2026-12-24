---- MODULE Facilitator ----
\* models: integrations/conference-room/coordinator.ts
\* models: integrations/conference-room/facilitator.ts
\* words: One amendment goes to a vote. More questions can trigger paced discussion, never a round cap. Old replies cannot cross a suspended drive.
EXTENDS Naturals, TLAPS

\* DraftChair covers first proposal selection. One outstanding request represents the last
\* response in a phase (including bounded research/repair). Journal checks the
\* individual ballots and authority. Two drive generations expose stale replies.
\* burst saturates after the two immediate follow-ups; pace abstracts the
\* interruptible timer, including when the cycle itself already took that long.
\* lastWake distinguishes timer and stale-callback returns from previously seen states.
VARIABLES phase, turn, waiting, stage, burst, expired, unsafe, lastWake
vars == <<phase, turn, waiting, stage, burst, expired, unsafe, lastWake>>
Init == /\ phase = "live" /\ turn = 1 /\ waiting = 0 /\ stage = "open"
        /\ burst = 0 /\ expired = FALSE /\ unsafe = FALSE /\ lastWake = "initial"

\* code: integrations/conference-room/facilitator.ts:109
Dispatch == /\ phase = "live" /\ waiting = 0 /\ stage # "pace" /\ waiting' = turn
            /\ UNCHANGED <<phase, turn, stage, burst, expired, unsafe, lastWake>>
Reply == /\ waiting = turn /\ phase = "live" /\ waiting' = 0
         /\ unsafe' = (unsafe \/ expired) /\ UNCHANGED <<turn, expired, lastWake>>
\* code: integrations/conference-room/facilitator.ts:211
Amend == /\ Reply /\ stage = "open" /\ stage' = "amended"
         /\ UNCHANGED <<phase, burst>>
\* code: integrations/conference-room/facilitator.ts:214
Call == /\ Reply /\ stage \in {"open", "amended"} /\ stage' = "voting"
        /\ UNCHANGED <<phase, burst>>
\* Withdraw an invalid original, or close the actual ballot.
\* code: integrations/conference-room/facilitator.ts:245
Resolve == /\ Reply /\ stage \in {"open", "voting"} /\ stage' = "review"
           /\ UNCHANGED <<phase, burst>>
\* code: integrations/conference-room/facilitator.ts:252
Unanimous == /\ Reply /\ stage = "review" /\ phase' = "completed"
             /\ UNCHANGED <<stage, burst>>
\* code: integrations/conference-room/facilitator.ts:266
More == /\ Reply /\ stage = "review" /\ UNCHANGED phase
        /\ stage' = IF burst = 2 THEN "pace" ELSE "question"
        /\ burst' = IF burst = 2 THEN burst ELSE burst + 1
\* code: integrations/conference-room/facilitator.ts:274
Pace == /\ phase = "live" /\ stage = "pace" /\ waiting = 0 /\ stage' = "question"
        /\ lastWake' = "timer" /\ UNCHANGED <<phase, turn, waiting, burst, expired, unsafe>>
\* Answer directly or start a distinct motion. Neither amends a settled decision.
\* code: integrations/conference-room/facilitator.ts:280
Respond == /\ Reply /\ stage = "question" /\ stage' \in {"review", "open"}
           /\ UNCHANGED <<phase, burst>>
\* code: integrations/conference-room/coordinator.ts:130
TimeUp == /\ phase \in {"live", "stalled"} /\ phase' = "expired" /\ expired' = TRUE
          /\ UNCHANGED <<turn, waiting, stage, burst, unsafe, lastWake>>
\* Only exceptional failures, not ordinary continuation, can block a drive.
\* code: integrations/conference-room/coordinator.ts:186
Failure == /\ phase = "live" /\ phase' = "stalled"
           /\ UNCHANGED <<turn, waiting, stage, burst, expired, unsafe, lastWake>>
\* Guidance/extension restarts from the journal, preserving an open amendment.
\* code: integrations/conference-room/coordinator.ts:197
Human == /\ phase \in {"expired", "stalled", "live"} /\ turn < 2 /\ turn' = turn + 1
         /\ phase' = "live" /\ expired' = FALSE /\ burst' = 0
         /\ stage' = IF stage \in {"pace", "question"} THEN "review" ELSE stage
         /\ UNCHANGED <<waiting, unsafe, lastWake>>
\* code: integrations/conference-room/coordinator.ts:137
Cancel == /\ phase \in {"live", "expired", "stalled"} /\ phase' = "cancelled"
          /\ UNCHANGED <<turn, waiting, stage, burst, expired, unsafe, lastWake>>
\* code: integrations/conference-room/coordinator.ts:175
Discard == /\ waiting # 0 /\ (waiting # turn \/ phase # "live") /\ waiting' = 0
           /\ lastWake' = "stale" /\ UNCHANGED <<phase, turn, stage, burst, expired, unsafe>>
Drive == Dispatch \/ Amend \/ Call \/ Resolve \/ Unanimous \/ More \/ Pace \/ Respond
Next == Drive \/ TimeUp \/ Failure \/ Human \/ Cancel \/ Discard
Spec == Init /\ [][Next]_vars /\ WF_vars(Pace)
TypeOK == /\ phase \in {"live", "expired", "stalled", "completed", "cancelled"}
          /\ turn \in 1..2 /\ waiting \in 0..2 /\ burst \in 0..2
          /\ stage \in {"open", "amended", "voting", "review", "question", "pace"}
          /\ lastWake \in {"initial", "timer", "stale"}
          /\ expired \in BOOLEAN /\ unsafe \in BOOLEAN
Fenced == /\ ~unsafe /\ waiting <= turn /\ (expired => phase \in {"expired", "cancelled"})
          /\ (stage = "pace" => waiting = 0 /\ burst = 2)
          /\ (phase = "completed" => stage = "review" /\ waiting = 0)
\* Live drives always have a non-owner path forward, even after repeated questions.
Autonomous == phase = "live" => ENABLED (Drive \/ Discard)
VoteAfterAmendment == [][stage = "amended" /\ Reply => stage' = "voting"]_vars
TimerReturns == (phase = "live" /\ stage = "pace") ~> (phase # "live" \/ stage # "pace")
Inv == TypeOK /\ Fenced
THEOREM Holds == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Fenced
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Dispatch => Inv' BY SMT DEF Inv, TypeOK, Fenced, Dispatch
  <2>2. Inv /\ Amend => Inv' BY SMT DEF Inv, TypeOK, Fenced, Amend, Reply
  <2>3. Inv /\ Call => Inv' BY SMT DEF Inv, TypeOK, Fenced, Call, Reply
  <2>4. Inv /\ Resolve => Inv' BY SMT DEF Inv, TypeOK, Fenced, Resolve, Reply
  <2>5. Inv /\ Unanimous => Inv' BY SMT DEF Inv, TypeOK, Fenced, Unanimous, Reply
  <2>6. Inv /\ More => Inv' BY SMT DEF Inv, TypeOK, Fenced, More, Reply
  <2>7. Inv /\ Pace => Inv' BY SMT DEF Inv, TypeOK, Fenced, Pace
  <2>8. Inv /\ Respond => Inv' BY SMT DEF Inv, TypeOK, Fenced, Respond, Reply
  <2>9. Inv /\ TimeUp => Inv' BY SMT DEF Inv, TypeOK, Fenced, TimeUp
  <2>10. Inv /\ Failure => Inv' BY SMT DEF Inv, TypeOK, Fenced, Failure
  <2>11. Inv /\ Human => Inv' BY SMT DEF Inv, TypeOK, Fenced, Human
  <2>12. Inv /\ Cancel => Inv' BY SMT DEF Inv, TypeOK, Fenced, Cancel
  <2>13. Inv /\ Discard => Inv' BY SMT DEF Inv, TypeOK, Fenced, Discard
  <2>14. Inv /\ UNCHANGED vars => Inv' BY DEF Inv, TypeOK, Fenced, vars
  <2>15. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11, <2>12, <2>13, <2>14 DEF Next, Drive
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
