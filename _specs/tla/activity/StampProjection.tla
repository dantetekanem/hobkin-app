---- MODULE StampProjection ----
EXTENDS TLAPS
\* models: ui/src/features/agent-activity/stamp.ts, ui/src/features/reports/time.ts
VARIABLE input
\* words: A received timestamp is absent, today, or on another day.
Inputs == {"absent", "today", "other"}
\* words: Initially no timestamp is present.
Init == input = "absent"
\* code: ui/src/features/agent-activity/stamp.ts:26
\* words: Display observes a timestamp or its absence.
Observe == input' \in Inputs
Spec == Init /\ [][Observe]_input
\* words: A row has a stamp only if its input has a time.
HasStamp == input # "absent"
\* words: A stamp adds a calendar date only for another day.
HasDate == input = "other"
\* words: Absent input cannot manufacture a timestamp; other-day input has its date.
Safe == /\ input \in Inputs
        /\ (input = "absent" => ~HasStamp /\ ~HasDate)
        /\ (input = "today" => HasStamp /\ ~HasDate)
        /\ (input = "other" => HasStamp /\ HasDate)
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Inputs, HasStamp, HasDate
THEOREM StepSafety == Safe /\ Observe => Safe'
BY DEF Safe, Observe, Inputs, HasStamp, HasDate
====
