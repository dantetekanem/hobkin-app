---- MODULE NotificationReceipts ----
EXTENDS TLAPS
\* models: ui/src/features/notifications/request.ts
CONSTANTS Homes, Ids
VARIABLES known, told, dispatched
vars == <<known, told, dispatched>>
Keys == Homes \X Ids

\* words: No home has been visited and no receipt has been stored.
Init == known = {} /\ told = {} /\ dispatched = {}

\* code: ui/src/features/notifications/request.ts:62
\* words: First contact marks the currently waiting keys without dispatch.
FirstContact ==
    \E h \in Homes \ known: \E waiting \in SUBSET ({h} \X Ids):
        /\ known' = known \cup {h}
        /\ told' = told \cup waiting
        /\ UNCHANGED dispatched

\* code: ui/src/features/notifications/request.ts:115
\* words: Foreground or refused needs are consumed without dispatch.
Consume ==
    \E k \in (known \X Ids) \ told:
        /\ told' = told \cup {k}
        /\ UNCHANGED <<known, dispatched>>

\* code: ui/src/features/notifications/request.ts:136
\* words: A fresh, authorized background dispatch with a stable target records its receipt.
Dispatch ==
    \E k \in (known \X Ids) \ told:
        /\ told' = told \cup {k}
        /\ dispatched' = dispatched \cup {k}
        /\ UNCHANGED known

\* code: ui/src/features/notifications/request.ts:142
\* words: Failure and stale targets leave receipts unchanged and permit retry.
Retry == UNCHANGED vars

\* words: One bounded stable-target refresh, with persistent readable storage and no eviction.
Next == FirstContact \/ Consume \/ Dispatch \/ Retry
Spec == Init /\ [][Next]_vars

\* words: Every accepted dispatch is recorded in its own home's receipts.
ReceiptSafety == dispatched \subseteq told /\ told \subseteq (known \X Ids)

THEOREM InitialSafety == Init => ReceiptSafety
BY DEF Init, ReceiptSafety

THEOREM PreserveSafety == ReceiptSafety /\ [Next]_vars => ReceiptSafety'
BY SMT DEF ReceiptSafety, Next, FirstContact, Consume, Dispatch, Retry, vars

THEOREM NoRepeat == ReceiptSafety /\ Dispatch => \E k \in Keys \ dispatched: dispatched' = dispatched \cup {k}
BY SMT DEF ReceiptSafety, Dispatch, Keys
====
