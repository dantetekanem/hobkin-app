---- MODULE StampDisplay ----
\* models: ui/src/features/agent-activity/stamp.ts
EXTENDS TLAPS
VARIABLES age, shown
vars == <<age, shown>>
\* words: Relative calendar age determines the date precision; missing timestamps stay missing.
Ages == {"missing", "today", "sameYear", "otherYear"}
\* words: The display shows time alone today, a date on another day and a year in another year.
Display(a) == CASE a = "missing" -> "absent"
                [] a = "today" -> "time"
                [] a = "sameYear" -> "day"
                [] OTHER -> "year"
\* words: A missing time has no stamp initially.
Init == /\ age = "missing" /\ shown = "absent"
\* code: ui/src/features/agent-activity/stamp.ts:24
\* words: Observing a row recalculates the stamp precision from its calendar age.
Observe == \E a \in Ages: /\ age' = a /\ shown' = Display(a)
\* words: Every row uses precisely the date information warranted by its timestamp.
Invariant == /\ age \in Ages /\ shown = Display(age)
             /\ (shown = "absent" <=> age = "missing")
             /\ (shown = "time" <=> age = "today")
             /\ (shown = "year" <=> age = "otherYear")
\* words: Rows may be observed repeatedly.
Spec == Init /\ [][Observe]_vars
THEOREM Init => Invariant
BY DEF Init, Invariant, Ages, Display
THEOREM Invariant /\ Observe => Invariant'
BY SMT DEF Invariant, Observe, Ages, Display
====
