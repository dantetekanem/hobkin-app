---- MODULE WorkMacNewest ----
\* models: ui/src/features/agent-activity/newest.ts
\* words: Appending rows while reading keeps the first displayed row instead of sliding the newest-forty window.
EXTENDS Naturals, TLAPS
\* Model the long transcript after its first page, with append-only row keys. The finite check stops adding at 43.
\* drawn is the requested budget, earlier the index of the first row actually drawn.
\* resumed distinguishes returning to the newest rows from opening at that same position.
VARIABLES total, drawn, earlier, pinned, resumed
vars == <<total, drawn, earlier, pinned, resumed>>
Init == /\ total = 41 /\ drawn = 40 /\ earlier = 1 /\ pinned = TRUE /\ resumed = FALSE
Shown == total - earlier
\* code: ui/src/features/agent-activity/newest.ts:19
\* words: Show more expands from the reader's actual first row.
More == /\ earlier > 0
        /\ drawn' = IF Shown + 40 <= total THEN Shown + 40 ELSE total
        /\ earlier' = total - drawn' /\ UNCHANGED <<total, pinned, resumed>>
\* code: ui/src/features/agent-activity/newest.ts:65
\* words: A new row extends the current slice while reading. Following rolls the slice forward.
Append == /\ total < 43 /\ total' = total + 1 /\ UNCHANGED <<drawn, pinned, resumed>>
          /\ earlier' = IF pinned THEN total' - drawn ELSE earlier
\* code: ui/src/features/agent-activity/newest.ts:62
Read == /\ pinned /\ pinned' = FALSE /\ UNCHANGED <<total, drawn, earlier, resumed>>
\* code: ui/src/features/agent-activity/newest.ts:68
Newest == /\ ~pinned /\ resumed' = TRUE /\ pinned' = TRUE /\ earlier' = total - drawn /\ UNCHANGED <<total, drawn>>
Next == More \/ Append \/ Read \/ Newest
Spec == Init /\ [][Next]_vars
Safe == /\ total \in Nat /\ drawn \in Nat /\ earlier \in Nat /\ pinned \in BOOLEAN /\ resumed \in BOOLEAN
        /\ drawn <= total /\ earlier <= total - drawn
        /\ (pinned => earlier = total - drawn)
THEOREM InitialSafety == Init => Safe
BY SMT DEF Init, Safe
THEOREM StepSafety == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, vars, More, Append, Read, Newest, Shown
THEOREM History == Spec => []Safe
BY InitialSafety, StepSafety, PTL DEF Spec
THEOREM ReadingAppend == Safe /\ ~pinned /\ Append => earlier' = earlier /\ Shown' = Shown + 1
BY SMT DEF Safe, Append, Shown
====
