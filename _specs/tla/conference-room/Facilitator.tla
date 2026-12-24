---- MODULE Facilitator ----
\* models: integrations/conference-room/coordinator.ts
\* models: integrations/conference-room/facilitator.ts
\* models: integrations/conference-room/contributions.ts
\* words: Every amendment is challenged again. An objection returns to its author; timers, expiry and cancellation fence late answers.
EXTENDS Naturals, TLAPS

\* A subject's current last unresolved question and last outstanding reply.
\* Further edits cycle through fresh, never directly into the vote.
\* Journal and Coverage model individual votes, screening and report review.
\* Two drive generations expose stale replies; late tracks the discard outcome.
VARIABLES phase, turn, waiting, stage, expired, unsafe, late
vars == <<phase, turn, waiting, stage, expired, unsafe, late>>
Init == /\ phase = "live" /\ turn = 1 /\ waiting = 0 /\ stage = "fresh"
        /\ expired = FALSE /\ unsafe = FALSE /\ late = FALSE
\* code: integrations/conference-room/contributions.ts:133
Dispatch == /\ phase = "live" /\ waiting = 0 /\ stage # "pace" /\ waiting' = turn
            /\ UNCHANGED <<phase, turn, stage, expired, unsafe, late>>
Reply == /\ waiting = turn /\ phase = "live" /\ waiting' = 0
         /\ unsafe' = (unsafe \/ expired) /\ UNCHANGED <<turn, expired, late>>
\* code: integrations/conference-room/facilitator.ts:134
Challenge == /\ Reply /\ stage = "fresh" /\ stage' \in {"challenged","objected"}
             /\ UNCHANGED phase
\* code: integrations/conference-room/facilitator.ts:162
Amend == /\ Reply /\ stage \in {"challenged","objected"} /\ stage' = "fresh"
         /\ UNCHANGED phase
\* code: integrations/conference-room/facilitator.ts:163
Answer == /\ Reply /\ stage = "objected" /\ stage' = "answered" /\ UNCHANGED phase
\* code: integrations/conference-room/facilitator.ts:171
Assess == /\ Reply /\ stage = "answered" /\ stage' \in {"pace","responded"} /\ UNCHANGED phase
\* code: integrations/conference-room/contributions.ts:113
Pace == /\ phase = "live" /\ stage = "pace" /\ waiting = 0 /\ stage' = "objected"
        /\ UNCHANGED <<phase, turn, waiting, expired, unsafe, late>>
\* code: integrations/conference-room/facilitator.ts:175
Call == /\ Reply /\ stage \in {"challenged","responded"} /\ stage' = "voting" /\ UNCHANGED phase
\* code: integrations/conference-room/facilitator.ts:181
Resolve == /\ Reply /\ stage = "voting" /\ stage' = "review" /\ UNCHANGED phase
\* code: integrations/conference-room/facilitator.ts:164
Withdraw == /\ Reply /\ stage \in {"challenged","objected"} /\ stage' = "withdrawn" /\ UNCHANGED phase
\* code: integrations/conference-room/facilitator.ts:207
Unanimous == /\ Reply /\ stage = "review" /\ phase' = "completed" /\ UNCHANGED stage
\* code: integrations/conference-room/facilitator.ts:229
More == /\ Reply /\ stage \in {"review","withdrawn"} /\ stage' = "fresh" /\ UNCHANGED phase
\* code: integrations/conference-room/coordinator.ts:158
TimeUp == /\ phase \in {"live", "stalled"} /\ phase' = "expired" /\ expired' = TRUE
          /\ UNCHANGED <<turn, waiting, stage, unsafe, late>>
\* code: integrations/conference-room/coordinator.ts:224
Failure == /\ phase = "live" /\ phase' = "stalled"
           /\ UNCHANGED <<turn, waiting, stage, expired, unsafe, late>>
\* code: integrations/conference-room/coordinator.ts:234
Human == /\ phase \in {"expired", "stalled", "live"} /\ turn < 2 /\ turn' = turn + 1
         /\ phase' = "live" /\ expired' = FALSE /\ UNCHANGED <<waiting, stage, unsafe, late>>
\* code: integrations/conference-room/coordinator.ts:166
Cancel == /\ phase \in {"live", "expired", "stalled"} /\ phase' = "cancelled"
          /\ UNCHANGED <<turn, waiting, stage, expired, unsafe, late>>
\* code: integrations/conference-room/coordinator.ts:210
Discard == /\ waiting # 0 /\ (waiting # turn \/ phase # "live") /\ waiting' = 0
           /\ late' = TRUE /\ UNCHANGED <<phase, turn, stage, expired, unsafe>>
Drive == Dispatch \/ Challenge \/ Amend \/ Answer \/ Assess \/ Pace \/ Call \/ Resolve \/ Withdraw \/ Unanimous \/ More
Next == Drive \/ TimeUp \/ Failure \/ Human \/ Cancel \/ Discard
Spec == Init /\ [][Next]_vars /\ WF_vars(Pace)
TypeOK == /\ phase \in {"live", "expired", "stalled", "completed", "cancelled"}
          /\ turn \in 1..2 /\ waiting \in 0..2
          /\ stage \in {"fresh","challenged","objected","answered","responded","pace","voting","review","withdrawn"}
          /\ late \in BOOLEAN /\ expired \in BOOLEAN /\ unsafe \in BOOLEAN
Fenced == /\ ~unsafe /\ waiting <= turn /\ (expired => phase \in {"expired", "cancelled"})
          /\ (stage = "pace" => waiting = 0)
          /\ (phase = "completed" => stage = "review" /\ waiting = 0)
Autonomous == phase = "live" => ENABLED (Drive \/ Discard)
ChallengeEveryRevision == [][(stage # "voting" /\ stage' = "voting") => stage \in {"challenged","responded"}]_vars
TimerReturns == (phase = "live" /\ stage = "pace") ~> (phase # "live" \/ stage # "pace")
Inv == TypeOK /\ Fenced
THEOREM Holds == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Fenced
<1>2. Inv /\ [Next]_vars => Inv'
<2>1. Inv /\ Dispatch => Inv' BY SMT DEF Inv, TypeOK, Fenced, Dispatch, Reply
<2>2. Inv /\ Challenge => Inv' BY SMT DEF Inv, TypeOK, Fenced, Challenge, Reply
<2>3. Inv /\ Amend => Inv' BY SMT DEF Inv, TypeOK, Fenced, Amend, Reply
<2>4. Inv /\ Answer => Inv' BY SMT DEF Inv, TypeOK, Fenced, Answer, Reply
<2>5. Inv /\ Assess => Inv' BY SMT DEF Inv, TypeOK, Fenced, Assess, Reply
<2>6. Inv /\ Pace => Inv' BY SMT DEF Inv, TypeOK, Fenced, Pace, Reply
<2>7. Inv /\ Call => Inv' BY SMT DEF Inv, TypeOK, Fenced, Call, Reply
<2>8. Inv /\ Resolve => Inv' BY SMT DEF Inv, TypeOK, Fenced, Resolve, Reply
<2>9. Inv /\ Withdraw => Inv' BY SMT DEF Inv, TypeOK, Fenced, Withdraw, Reply
<2>10. Inv /\ Unanimous => Inv' BY SMT DEF Inv, TypeOK, Fenced, Unanimous, Reply
<2>11. Inv /\ More => Inv' BY SMT DEF Inv, TypeOK, Fenced, More, Reply
<2>12. Inv /\ TimeUp => Inv' BY SMT DEF Inv, TypeOK, Fenced, TimeUp, Reply
<2>13. Inv /\ Failure => Inv' BY SMT DEF Inv, TypeOK, Fenced, Failure, Reply
<2>14. Inv /\ Human => Inv' BY SMT DEF Inv, TypeOK, Fenced, Human, Reply
<2>15. Inv /\ Cancel => Inv' BY SMT DEF Inv, TypeOK, Fenced, Cancel, Reply
<2>16. Inv /\ Discard => Inv' BY SMT DEF Inv, TypeOK, Fenced, Discard, Reply
<2>17. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, Fenced
<2>18. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11, <2>12, <2>13, <2>14, <2>15, <2>16, <2>17 DEF Next, Drive
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
