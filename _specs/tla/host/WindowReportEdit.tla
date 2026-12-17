---- MODULE WindowReportEdit ----
\* models: host/src/state-sync.ts, host/src/windows.ts, ui/src/lib/host/state.ts
\* words: An ordered window and a legacy window see the same filtered reports after each delivery.
EXTENDS Naturals, Sequences, TLAPS

\* Rows stand for serialized content, not IDs. A to B may be a nested edit to the same report.
\* Delivery is atomic on each successful publish, as in WindowActivityTail. No lossy sockets.
\* A report-edit reader can disconnect. A legacy reader stays connected and always takes whole lists.
CONSTANT Rows
VARIABLES source, reader, legacy, connected, delivery
vars == <<source, reader, legacy, connected, delivery>>
Lists == UNION {[1..n -> Rows] : n \in 0..3}

TypeOK == /\ source \in Lists /\ reader \in Lists /\ legacy \in Lists
          /\ connected \in BOOLEAN /\ delivery \in {"whole", "edit", "reset"}
Agreement == /\ legacy = source /\ (connected => reader = source)
Inv == TypeOK /\ Agreement
Init == /\ source = <<>> /\ reader = <<>> /\ legacy = <<>>
        /\ connected = TRUE /\ delivery = "reset"

\* A common prefix and suffix surround the replaced span. Consider all legal splits, not
\* just the maximal common ends. A filtered-out row is a deletion; its return is an insertion.
\* code: host/src/state-sync.ts:43
Edit == /\ connected /\ Len(source) \in Nat
        /\ \E prefix \in 0..Len(source) : \E suffix \in 0..(Len(source) - prefix), added \in Lists :
             LET remove == Len(source) - prefix - suffix
                 updated == SubSeq(source, 1, prefix) \o added \o SubSeq(source, Len(source) - suffix + 1, Len(source))
             IN /\ prefix + suffix > 0 /\ updated \in Lists /\ updated # source
                /\ source' = updated /\ legacy' = updated
                /\ reader' = SubSeq(reader, 1, prefix) \o added \o SubSeq(reader, prefix + remove + 1, Len(reader))
        /\ delivery' = "edit" /\ UNCHANGED connected

\* A bulk change, dropped key (empty here) or owner reset does not depend on previous rows.
\* code: host/src/windows.ts:179
Whole == /\ source' \in Lists /\ legacy' = source'
         /\ reader' = IF connected THEN source' ELSE reader
         /\ delivery' = "whole" /\ UNCHANGED connected

\* code: host/src/windows.ts:162
Disconnect == /\ connected /\ connected' = FALSE
              /\ UNCHANGED <<source, reader, legacy, delivery>>
\* code: host/src/windows.ts:158
Reopen == /\ ~connected /\ connected' = TRUE /\ reader' = source
          /\ delivery' = "reset" /\ UNCHANGED <<source, legacy>>

Next == Edit \/ Whole \/ Disconnect \/ Reopen
Spec == Init /\ [][Next]_vars

THEOREM Initial == Init => Inv
BY SMT DEF Init, Inv, Agreement, TypeOK, Lists
THEOREM Inductive == Inv /\ [Next]_vars => Inv'
<1>1. Inv /\ Edit => Inv' BY SMT DEF Inv, Agreement, TypeOK, Edit
<1>2. Inv /\ Whole => Inv' BY SMT DEF Inv, Agreement, TypeOK, Whole
<1>3. Inv /\ Disconnect => Inv' BY SMT DEF Inv, Agreement, TypeOK, Disconnect
<1>4. Inv /\ Reopen => Inv' BY SMT DEF Inv, Agreement, TypeOK, Reopen
<1>5. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, Agreement, TypeOK
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next
THEOREM AlwaysAligned == Spec => []Inv
BY PTL, Initial, Inductive DEF Spec
====
