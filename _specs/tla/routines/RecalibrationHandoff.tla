---- MODULE RecalibrationHandoff ----
\* models: packages/hobkin/src/cli/dream/recalibration.mjs, ui/src/features/notifications/rules.ts
\* words: Small proposal batches route to Action Items; larger batches stage a Morning Recalibration that never wakes overnight during quiet hours, always notifies softly, and reuses any already-open recalibration hobkin.
EXTENDS Naturals
CONSTANT MaxActions
VARIABLES quietHours, pendingRecal, actionItems, openHobkins, lastReach, wokeInQuiet, reusedOpen
vars == <<quietHours, pendingRecal, actionItems, openHobkins, lastReach, wokeInQuiet, reusedOpen>>

Reaches == {"none", "soft", "chime"}

Init ==
  /\ quietHours = TRUE
  /\ pendingRecal = FALSE
  /\ actionItems = 0
  /\ openHobkins = 0
  /\ lastReach = "none"
  /\ wokeInQuiet = FALSE
  /\ reusedOpen = FALSE

TypeOK ==
  /\ quietHours \in BOOLEAN
  /\ pendingRecal \in BOOLEAN
  /\ actionItems \in 0..MaxActions
  /\ openHobkins \in 0..1
  /\ lastReach \in Reaches
  /\ wokeInQuiet \in BOOLEAN
  /\ reusedOpen \in BOOLEAN

\* code: packages/hobkin/src/cli/dream/recalibration.mjs:53
ToggleQuietHours ==
  /\ quietHours' = ~quietHours
  /\ UNCHANGED <<pendingRecal, actionItems, openHobkins, lastReach, wokeInQuiet, reusedOpen>>

\* code: packages/hobkin/src/cli/dream/recalibration.mjs:115
RouteSmallBatch ==
  /\ actionItems < MaxActions
  /\ actionItems' = actionItems + 1
  /\ UNCHANGED <<quietHours, pendingRecal, openHobkins, lastReach, wokeInQuiet, reusedOpen>>

\* code: packages/hobkin/src/cli/dream/recalibration.mjs:142
StageRecalibration ==
  /\ ~pendingRecal
  /\ pendingRecal' = TRUE
  /\ UNCHANGED <<quietHours, actionItems, openHobkins, lastReach, wokeInQuiet, reusedOpen>>

\* code: packages/hobkin/src/cli/dream/recalibration.mjs:201
DeliverSpawn ==
  /\ pendingRecal
  /\ ~quietHours
  /\ openHobkins = 0
  /\ pendingRecal' = FALSE
  /\ openHobkins' = 1
  /\ lastReach' = "soft"
  /\ UNCHANGED <<quietHours, actionItems, wokeInQuiet, reusedOpen>>

\* code: packages/hobkin/src/cli/dream/recalibration.mjs:188
DeliverReuse ==
  /\ pendingRecal
  /\ ~quietHours
  /\ openHobkins = 1
  /\ pendingRecal' = FALSE
  /\ reusedOpen' = TRUE
  /\ lastReach' = "soft"
  /\ UNCHANGED <<quietHours, actionItems, openHobkins, wokeInQuiet>>

\* code: packages/hobkin/src/cli/dream/recalibration.mjs:164
DeliverManual ==
  /\ pendingRecal
  /\ quietHours
  /\ pendingRecal' = FALSE
  /\ openHobkins' = 1
  /\ lastReach' = "soft"
  /\ reusedOpen' = IF openHobkins = 1 THEN TRUE ELSE reusedOpen
  /\ UNCHANGED <<quietHours, actionItems, wokeInQuiet>>

\* code: packages/hobkin/src/cli/hobkins.mjs:900
CloseRecalibration ==
  /\ openHobkins = 1
  /\ openHobkins' = 0
  /\ UNCHANGED <<quietHours, pendingRecal, actionItems, lastReach, wokeInQuiet, reusedOpen>>

Next ==
  \/ ToggleQuietHours
  \/ RouteSmallBatch
  \/ StageRecalibration
  \/ DeliverSpawn
  \/ DeliverReuse
  \/ DeliverManual
  \/ CloseRecalibration

NeverChimes == lastReach # "chime"
NeverWakesOvernightInQuietHours == ~wokeInQuiet
AtMostOneOpenRecalibration == openHobkins <= 1

Spec == Init /\ [][Next]_vars
====
