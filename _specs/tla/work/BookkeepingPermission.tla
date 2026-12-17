---- MODULE BookkeepingPermission ----
\* models: packages/hobkin/src/cli/application.mjs, packages/hobkin/src/cli/work/director.mjs, packages/hobkin/src/cli/run-bookkeeping.mjs, packages/hobkin/src/cli/bookkeeping-files.mjs, host/src/claude-code/asking.ts, host/src/antigravity/asking.ts
\* words: A host dispatch can pre-approve one native edit only to its assigned bookkeeping, and an expired callback cannot approve another edit.
EXTENDS TLAPS

\* This models the host decision, not the native engine's later filesystem operation.
\* Caller and native describe the handler dispatch; safe describes its synchronous path check.
\* The file names abstract exact path equality, not a directory prefix.
VARIABLES phase, active, bound, receipt
vars == <<phase, active, bound, receipt>>

Owners == {"original", "replacement"}
Callers == {"root", "helper"}
OwnFiles == {"check-memory", "assigned-pr", "project-notes", "assigned-guide"}
Files == OwnFiles \cup {"other-check", "other-item", "other-project", "directions", "state"}
NoReceipt == [outcome |-> "none", caller |-> "helper", file |-> "state", native |-> FALSE, safe |-> FALSE]
AskReceipt == [NoReceipt EXCEPT !.outcome = "ask"]

Init == /\ phase = "idle" /\ active = "none" /\ bound = "none" /\ receipt = NoReceipt

\* code: packages/hobkin/src/cli/runtime.mjs:893
\* words: A tracked run is admitted before its harness starts.
Admit == /\ phase = "idle" /\ phase' = "admitted" /\ active' = "original"
         /\ receipt' = NoReceipt /\ UNCHANGED bound

\* code: packages/hobkin/src/cli/application.mjs:689
\* words: Only the matching live identity binds a callback for this dispatch.
Bind(o) == /\ phase = "admitted" /\ active = o /\ bound' = o
           /\ phase' = "open" /\ receipt' = NoReceipt /\ UNCHANGED active

\* code: packages/hobkin/src/cli/application.mjs:693
\* words: Stopping, closing or finishing invalidates the callback even before teardown completes.
Revoke == /\ phase = "open" /\ phase' = "closed" /\ receipt' = NoReceipt
          /\ UNCHANGED <<active, bound>>

\* code: packages/hobkin/src/cli/application.mjs:694
\* words: A different active identity cannot reuse the original callback.
Replace == /\ phase = "open" /\ active = "original" /\ active' = "replacement"
           /\ receipt' = NoReceipt /\ UNCHANGED <<phase, bound>>

\* words: The matching native handler and exact safe target must all agree while the same dispatch is live.
Selected(c, f, n, s) == /\ phase = "open" /\ active = bound /\ bound # "none"
                        /\ c = "root" /\ f \in OwnFiles /\ n /\ s

\* code: host/src/claude-code/asking.ts:179
\* code: host/src/antigravity/asking.ts:139
\* words: A recognized update to a selected target gets one native permission reply.
Allow(c, f, n, s) == /\ Selected(c, f, n, s)
                     /\ receipt' = [outcome |-> "allow", caller |-> c, file |-> f, native |-> n, safe |-> s]
                     /\ UNCHANGED <<phase, active, bound>>

\* code: host/src/claude-code/asking.ts:182
\* code: host/src/antigravity/harness.ts:610
\* words: Every other request gets no automatic permission.
FallBack(c, f, n, s) == /\ ~Selected(c, f, n, s) /\ receipt' = AskReceipt
                        /\ UNCHANGED <<phase, active, bound>>

Next == \/ Admit \/ (\E o \in Owners : Bind(o)) \/ Revoke \/ Replace
        \/ \E c \in Callers, f \in Files, n \in BOOLEAN, s \in BOOLEAN : Allow(c, f, n, s) \/ FallBack(c, f, n, s)
Spec == Init /\ [][Next]_vars

\* words: Every decision and dispatch identity remains in its represented domain.
TypeOK == /\ phase \in {"idle", "admitted", "open", "closed"} /\ active \in Owners \cup {"none"} /\ bound \in Owners \cup {"none"}
          /\ receipt \in [outcome: {"none", "ask", "allow"}, caller: Callers, file: Files, native: BOOLEAN, safe: BOOLEAN]
\* words: An automatic approval is always for an exact, safe bookkeeping file on the root's native handler.
ExactApproval == receipt.outcome = "allow" => receipt.caller = "root" /\ receipt.file \in OwnFiles /\ receipt.native /\ receipt.safe
\* words: An automatic approval belongs to a live dispatch with an unchanged admission identity.
LiveApproval == receipt.outcome = "allow" => phase = "open" /\ active = bound /\ bound # "none"
Safety == TypeOK /\ ExactApproval /\ LiveApproval

THEOREM InitiallySafe == Init => Safety
BY DEF Init, Safety, TypeOK, ExactApproval, LiveApproval, NoReceipt, Owners, Callers, Files, OwnFiles

THEOREM StepSafe == Safety /\ [Next]_vars => Safety'
<1>1. ASSUME Safety, Admit PROVE Safety'
  BY <1>1 DEF Safety, TypeOK, ExactApproval, LiveApproval, Admit, NoReceipt, Owners, Callers, Files, OwnFiles
<1>2. ASSUME Safety, NEW o \in Owners, Bind(o) PROVE Safety'
  BY <1>2 DEF Safety, TypeOK, ExactApproval, LiveApproval, Bind, NoReceipt, Owners, Callers, Files, OwnFiles
<1>3. ASSUME Safety, Revoke PROVE Safety'
  BY <1>3 DEF Safety, TypeOK, ExactApproval, LiveApproval, Revoke, NoReceipt, Owners, Callers, Files, OwnFiles
<1>4. ASSUME Safety, Replace PROVE Safety'
  BY <1>4 DEF Safety, TypeOK, ExactApproval, LiveApproval, Replace, NoReceipt, Owners, Callers, Files, OwnFiles
<1>5. ASSUME Safety, NEW c \in Callers, NEW f \in Files, NEW n \in BOOLEAN, NEW s \in BOOLEAN, Allow(c, f, n, s) PROVE Safety'
  BY <1>5 DEF Safety, TypeOK, ExactApproval, LiveApproval, Allow, Selected
<1>6. ASSUME Safety, NEW c \in Callers, NEW f \in Files, NEW n \in BOOLEAN, NEW s \in BOOLEAN, FallBack(c, f, n, s) PROVE Safety'
  BY <1>6 DEF Safety, TypeOK, ExactApproval, LiveApproval, FallBack, AskReceipt, NoReceipt, Owners, Callers, Files, OwnFiles
<1>7. ASSUME Safety, UNCHANGED vars PROVE Safety'
  BY <1>7 DEF Safety, TypeOK, ExactApproval, LiveApproval, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7 DEF Next

THEOREM AlwaysSafe == Spec => []Safety
BY InitiallySafe, StepSafe, PTL DEF Spec
====
