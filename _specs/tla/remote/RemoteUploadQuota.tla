---- MODULE RemoteUploadQuota ----
\* models: host/src/remote/uploads.ts
\* words: Concurrent phone uploads reserve remaining bytes synchronously before quota checks so parallel opens never exceed the daily file allowance, and failures, cancellations and received pieces release reservations cleanly.
EXTENDS Naturals, TLAPS

CONSTANTS Limit, FileSize, MaxConcurrent
ASSUME QuotaBounds ==
  /\ Limit \in Nat /\ FileSize \in Nat /\ MaxConcurrent \in Nat
  /\ FileSize >= 1 /\ Limit >= FileSize /\ MaxConcurrent >= 2

\* spent: bytes already transferred over the relay today (counted in RelayDay).
\* checking: uploads currently awaiting files.open / hasRoomFor (each holds FileSize reserved).
\* openCount: admitted uploads still streaming pieces.
\* openRem: remaining reserved bytes across admitted open uploads.
\* everCancelled: witness flag so cancel transitions find distinct states in TLC.
VARIABLES spent, checking, openCount, openRem, everCancelled
vars == <<spent, checking, openCount, openRem, everCancelled>>

TotalReserved == checking * FileSize + openRem

\* code: host/src/remote/uploads.ts:248
Init ==
  /\ spent = 0 /\ checking = 0 /\ openCount = 0 /\ openRem = 0 /\ everCancelled = FALSE

\* Synchronous reservation in RemoteUploads.open before awaiting files.open / hasRoomFor.
\* code: host/src/remote/uploads.ts:253
BeginOpen ==
  /\ checking + openCount < MaxConcurrent
  /\ checking' = checking + 1
  /\ UNCHANGED <<spent, openCount, openRem, everCancelled>>

\* hasRoomFor(this.#reservedBytes()) admits only when spent + TotalReserved <= Limit.
\* code: host/src/remote/uploads.ts:261
Admit ==
  /\ checking > 0
  /\ spent + TotalReserved <= Limit
  /\ checking' = checking - 1
  /\ openCount' = openCount + 1
  /\ openRem' = openRem + FileSize
  /\ UNCHANGED <<spent, everCancelled>>

\* hasRoomFor rejects and #fail releases the pending reservation.
\* code: host/src/remote/uploads.ts:261
RejectQuota ==
  /\ checking > 0
  /\ spent + TotalReserved > Limit
  /\ checking' = checking - 1
  /\ UNCHANGED <<spent, openCount, openRem, everCancelled>>

\* Piece arrives in RemoteUploads.take: 1 byte moves from openRem to spent without growing spent + openRem.
\* code: host/src/remote/uploads.ts:272
TakePiece ==
  /\ openCount > 0 /\ openRem > 0
  /\ spent' = spent + 1
  /\ openRem' = openRem - 1
  /\ openCount' = IF openRem = 1 THEN 0 ELSE openCount
  /\ UNCHANGED <<checking, everCancelled>>

\* Admitted upload finishes when all its pieces are written (openCount drops while remaining open uploads keep openRem).
\* code: host/src/remote/uploads.ts:288
FinishOne ==
  /\ openCount > 1 /\ openRem <= (openCount - 1) * FileSize
  /\ openCount' = openCount - 1
  /\ UNCHANGED <<spent, checking, openRem, everCancelled>>

\* Cancel or session end releases a checking upload's reservation.
\* code: host/src/remote/uploads.ts:280
CancelChecking ==
  /\ checking > 0 /\ ~everCancelled
  /\ checking' = checking - 1
  /\ everCancelled' = TRUE
  /\ UNCHANGED <<spent, openCount, openRem>>

\* Cancel or session end releases an admitted upload's remaining reservation.
\* code: host/src/remote/uploads.ts:280
CancelOpen ==
  /\ openCount > 0 /\ openRem > 0
  /\ \E drop \in 1..openRem :
       /\ drop <= FileSize
       /\ openRem - drop <= (openCount - 1) * FileSize
       /\ openRem' = openRem - drop
       /\ openCount' = openCount - 1
  /\ everCancelled' = TRUE
  /\ UNCHANGED <<spent, checking>>

Next ==
  BeginOpen \/ Admit \/ RejectQuota \/ TakePiece \/ FinishOne \/ CancelChecking \/ CancelOpen

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ spent \in Nat /\ checking \in Nat /\ openCount \in Nat /\ openRem \in Nat
  /\ everCancelled \in BOOLEAN
  /\ checking + openCount <= MaxConcurrent
  /\ openRem <= openCount * FileSize
  /\ (openCount = 0 => openRem = 0)

\* Core safety invariant: bytes already transferred plus bytes still promised to admitted uploads NEVER exceed Limit.
BudgetSafe == spent + openRem <= Limit
SpentSafe == spent <= Limit
Inv == TypeOK /\ BudgetSafe /\ SpentSafe

MonotoneSpent == [][spent' >= spent /\ spent' + openRem' <= Limit]_vars

THEOREM Initial == Init => Inv
BY QuotaBounds, SMT DEF Init, Inv, TypeOK, BudgetSafe, SpentSafe
LEMMA OpenStep == Inv /\ (BeginOpen \/ Admit \/ RejectQuota) => Inv' /\ (spent' >= spent /\ spent' + openRem' <= Limit)
BY QuotaBounds, SMT DEF Inv, TypeOK, BudgetSafe, SpentSafe, TotalReserved, BeginOpen, Admit, RejectQuota
LEMMA StreamStep == Inv /\ (TakePiece \/ FinishOne) => Inv' /\ (spent' >= spent /\ spent' + openRem' <= Limit)
BY QuotaBounds, SMT DEF Inv, TypeOK, BudgetSafe, SpentSafe, TakePiece, FinishOne
LEMMA CancelStep == Inv /\ [CancelChecking \/ CancelOpen]_vars => Inv' /\ (spent' >= spent /\ spent' + openRem' <= Limit)
BY QuotaBounds, SMT DEF Inv, TypeOK, BudgetSafe, SpentSafe, CancelChecking, CancelOpen, vars
THEOREM Inductive == Inv /\ [Next]_vars => Inv' /\ (spent' >= spent /\ spent' + openRem' <= Limit)
BY OpenStep, StreamStep, CancelStep DEF Next
THEOREM AlwaysSafe == Spec => []Inv /\ MonotoneSpent
BY PTL, Initial, Inductive DEF Spec, MonotoneSpent
====
