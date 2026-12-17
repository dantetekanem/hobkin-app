---- MODULE AcpMediaCheckpoint ----
\* models: host/src/antigravity/harness.ts, host/src/antigravity/acp-client.ts
\* words: One ordinary prompt or slash command at an idle ACP boundary. The media estimate is abstracted to admission cases. A prior native overflow at the same checkpoint is included in historyFull; AcpMediaRecovery models explicit recovery. A native checkpoint must settle and leave room before the held prompt can be sent. AcpPromptOwnership models steering after dispatch.
EXTENDS TLAPS
VARIABLES budget, ordinary, tried, fresh, phase, autoSent, confirmed, sent
vars == <<budget, ordinary, tried, fresh, phase, autoSent, confirmed, sent>>

Budgets == {"fits", "near", "overWithFresh", "historyFull", "freshFull"}
Fresh == {"text", "attachment"}
Phases == {"gate", "compact", "cleared", "failed", "cancelled", "dispatched"}

TypeOK == /\ budget \in Budgets /\ ordinary \in BOOLEAN /\ tried \in BOOLEAN
          /\ fresh \in Fresh /\ phase \in Phases /\ autoSent \in BOOLEAN
          /\ confirmed \in BOOLEAN /\ sent \in Fresh \cup {"unsent"}

Init == /\ budget \in Budgets /\ ordinary \in BOOLEAN /\ tried \in BOOLEAN /\ fresh \in Fresh
        /\ phase = "gate" /\ autoSent = FALSE /\ confirmed = FALSE /\ sent = "unsent"

NeedCheckpoint == ordinary /\ ~tried /\ budget \in {"near", "overWithFresh"}
CanSendDirect == /\ budget # "freshFull"
                 /\ \/ ~ordinary \/ budget = "fits" \/ (budget = "near" /\ tried)

\* code: host/src/antigravity/harness.ts:1005
\* words: Send bare /compact, never the held words or attachments. A prior reservation for this checkpoint prevents a second attempt after resuming.
StartCompact == /\ phase = "gate" /\ NeedCheckpoint
                /\ phase' = "compact" /\ autoSent' = TRUE
                /\ UNCHANGED <<budget, ordinary, tried, fresh, confirmed, sent>>

\* code: host/src/antigravity/harness.ts:1010
\* words: agy acknowledged the request, a new completed checkpoint is visible and the estimate fits the original attachment.
AcceptCheckpoint == /\ phase = "compact"
                    /\ phase' = "cleared" /\ confirmed' = TRUE
                    /\ UNCHANGED <<budget, ordinary, tried, fresh, autoSent, sent>>

\* code: host/src/antigravity/harness.ts:1010
\* words: A rejected, unconfirmed or still-over-budget checkpoint cannot release the held prompt.
FailCheckpoint == /\ phase = "compact"
                  /\ phase' = "failed"
                  /\ UNCHANGED <<budget, ordinary, tried, fresh, autoSent, confirmed, sent>>

\* code: host/src/antigravity/harness.ts:992
\* words: The attachment or retained context is already too large and there is no eligible automatic checkpoint.
Refuse == /\ phase = "gate" /\ ~NeedCheckpoint /\ ~CanSendDirect
          /\ phase' = "failed"
          /\ UNCHANGED <<budget, ordinary, tried, fresh, autoSent, confirmed, sent>>

\* code: host/src/antigravity/harness.ts:1023
\* words: Stop before dispatch, including while agy is compacting. A late reply cannot send the user's turn.
Stop == /\ phase \in {"gate", "compact", "cleared"}
        /\ phase' = "cancelled"
        /\ UNCHANGED <<budget, ordinary, tried, fresh, autoSent, confirmed, sent>>

\* code: host/src/antigravity/harness.ts:1033
SendDirect == /\ phase = "gate" /\ CanSendDirect
              /\ phase' = "dispatched" /\ sent' = fresh
              /\ UNCHANGED <<budget, ordinary, tried, fresh, autoSent, confirmed>>

\* code: host/src/antigravity/harness.ts:1033
SendAfterCheckpoint == /\ phase = "cleared"
                       /\ phase' = "dispatched" /\ sent' = fresh
                       /\ UNCHANGED <<budget, ordinary, tried, fresh, autoSent, confirmed>>

Next == StartCompact \/ AcceptCheckpoint \/ FailCheckpoint \/ Refuse \/ Stop \/ SendDirect \/ SendAfterCheckpoint
Spec == Init /\ [][Next]_vars

\* words: There is no automatic retry through a prior reservation, or on a slash command.
ValidAttempt == autoSent => NeedCheckpoint

\* words: The gate and accepted checkpoint have the facts needed to release at most one prompt.
ProgressFacts == /\ (phase = "gate" => (~autoSent /\ ~confirmed))
                 /\ (phase = "compact" => (autoSent /\ ~confirmed))
                 /\ (phase = "cleared" => (autoSent /\ confirmed))

\* words: No original prompt is sent on refusal or cancellation. Dispatch keeps all fresh input, and checkpoint dispatch needs proof of completion.
SafeSend == /\ ((sent # "unsent") <=> (phase = "dispatched"))
            /\ (phase = "dispatched" => (sent = fresh /\ IF autoSent THEN confirmed ELSE CanSendDirect))

Inv == TypeOK /\ ValidAttempt /\ ProgressFacts /\ SafeSend

LEMMA InitOK == Init => Inv
  BY DEF Init, Inv, TypeOK, Phases, Fresh, ValidAttempt, NeedCheckpoint, ProgressFacts, SafeSend

LEMMA StepOK == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE DEF Phases, Fresh
<1>1. CASE StartCompact
  BY <1>1 DEF StartCompact, Inv, TypeOK, ValidAttempt, NeedCheckpoint, ProgressFacts, SafeSend
<1>2. CASE AcceptCheckpoint
  BY <1>2 DEF AcceptCheckpoint, Inv, TypeOK, ValidAttempt, NeedCheckpoint, ProgressFacts, SafeSend
<1>3. CASE FailCheckpoint
  BY <1>3 DEF FailCheckpoint, Inv, TypeOK, ValidAttempt, NeedCheckpoint, ProgressFacts, SafeSend
<1>4. CASE Refuse
  BY <1>4 DEF Refuse, Inv, TypeOK, ValidAttempt, NeedCheckpoint, ProgressFacts, SafeSend
<1>5. CASE Stop
  BY <1>5 DEF Stop, Inv, TypeOK, ValidAttempt, NeedCheckpoint, ProgressFacts, SafeSend
<1>6. CASE SendDirect
  BY <1>6 DEF SendDirect, Inv, TypeOK, ValidAttempt, NeedCheckpoint, ProgressFacts, SafeSend, CanSendDirect
<1>7. CASE SendAfterCheckpoint
  BY <1>7 DEF SendAfterCheckpoint, Inv, TypeOK, ValidAttempt, NeedCheckpoint, ProgressFacts, SafeSend
<1>8. CASE UNCHANGED vars
  BY <1>8 DEF vars, Inv, TypeOK, ValidAttempt, NeedCheckpoint, ProgressFacts, SafeSend, CanSendDirect
<1>9. QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitOK, StepOK, PTL DEF Spec
====
