---- MODULE ChatDayGroup ----
\* models: ui/src/features/chat/conversation.ts
EXTENDS TLAPS
VARIABLE lastDay, opened
vars == <<lastDay, opened>>
\* words: Zero denotes no timestamp, and three denotes no previous group.
Days == {0, 1, 2}
\* words: No group exists before the first message.
Init == lastDay = 3 /\ opened = FALSE
\* code: ui/src/features/chat/conversation.ts:240
\* words: A dated message starts a group only when its day differs; an undated message inherits the previous group.
Place(day) == /\ opened' = (lastDay = 3 \/ (day # 0 /\ day # lastDay))
              /\ lastDay' = IF opened' THEN day ELSE lastDay
\* words: Place one observed message at a time.
Next == \E day \in Days: Place(day)
Spec == Init /\ [][Next]_vars
\* words: The last group is absent or one of the represented days.
TypeOK == lastDay \in Days \cup {3} /\ opened \in BOOLEAN
THEOREM InitType == Init => TypeOK
BY DEF Init, TypeOK, Days
THEOREM StepType == TypeOK /\ Next => TypeOK'
BY SMT DEF TypeOK, Next, Place, Days
THEOREM UndatedStays == lastDay # 3 /\ Place(0) => ~opened' /\ lastDay' = lastDay
BY DEF Place
THEOREM DifferentDayOpens == \A day \in Days \ {0}: day # lastDay /\ Place(day) => opened' /\ lastDay' = day
BY DEF Place
THEOREM SameDayStays == lastDay # 3 /\ Place(lastDay) => ~opened' /\ lastDay' = lastDay
BY DEF Place
====
