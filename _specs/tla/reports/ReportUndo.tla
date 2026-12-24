---- MODULE ReportUndo ----
\* models: ui/src/features/reports/inbox.ts
EXTENDS TLC
VARIABLES listed, pending, settled
vars == <<listed, pending, settled>>
Reports == {"a", "b"}
\* words: No report is removed initially.
Init == listed = Reports /\ pending = {} /\ settled = {}
\* code: ui/src/features/reports/inbox.ts:154
\* words: Removing a listed report settles the previous pending removal.
Remove == \E id \in listed: /\ listed' = listed \ {id} /\ pending' = {id} /\ settled' = settled \cup pending
\* code: ui/src/features/reports/inbox.ts:161
\* words: Undo restores only the currently pending report.
Undo == /\ pending # {} /\ listed' = listed \cup pending /\ pending' = {} /\ UNCHANGED settled
\* code: ui/src/features/reports/inbox.ts:168
\* words: Expiry settles the pending removal.
Expire == /\ pending # {} /\ settled' = settled \cup pending /\ pending' = {} /\ UNCHANGED listed
\* words: The local inbox can remove, undo or settle.
Next == Remove \/ Undo \/ Expire
\* words: Every original report belongs to exactly one of the three sets.
Partition == /\ listed \cup pending \cup settled = Reports
             /\ listed \cap pending = {} /\ listed \cap settled = {} /\ pending \cap settled = {}
\* words: Settled reports cannot be restored by local undo.
Permanent == settled \subseteq settled'
\* words: The fixed local inventory follows these transitions.
Spec == Init /\ [][Next]_vars
THEOREM InitPartition == Init => Partition
BY DEF Init, Partition, Reports
THEOREM StepPartition == Partition /\ [Next]_vars => Partition'
BY DEF Partition, Next, Remove, Undo, Expire, vars, Reports
THEOREM StepPermanent == [Next]_vars => Permanent
BY DEF Permanent, Next, Remove, Undo, Expire, vars
====
