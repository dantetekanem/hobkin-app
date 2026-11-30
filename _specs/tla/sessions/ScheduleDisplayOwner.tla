---- MODULE ScheduleDisplayOwner ----
\* models: ui/src/features/schedules/schedules.ts
VARIABLES place, shown
Owners == {"main", "run:a", "hobkin:a", "run:b", "missing"}
Pages == Owners \ {"missing"}
vars == <<place, shown>>
\* words: The initial page displays only its own schedule.
Init == place = "main" /\ shown = {"main"}
\* words: Selecting a page projects a snapshot containing one schedule per owner.
\* code: ui/src/features/schedules/schedules.ts:39
Select == \E p \in Pages: /\ place' = p /\ shown' = {p}
\* words: A snapshot row owned by another agent or lacking an owner is never displayed here.
Safe == place \in Pages /\ shown = {place}
\* words: The initial page is isolated.
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe, Pages, Owners
\* words: Changing pages preserves display isolation.
THEOREM StepSafe == Safe /\ Select => Safe'
BY DEF Safe, Select
====
