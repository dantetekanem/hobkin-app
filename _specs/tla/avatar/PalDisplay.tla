---- MODULE PalDisplay ----
\* models: ui/src/avatar/pals.ts
VARIABLES mood, asking, working, endedWell, rested

\* words: The face has eighteen moods, grouped by the corresponding crab expression.
MoodGroups == [idle |-> {"idle"}, working |-> {"working", "focused"},
               thinking |-> {"thinking"}, searching |-> {"searching"},
               listening |-> {"listening", "confused"},
               happy |-> {"hello", "happy", "celebrating", "love", "wink"},
               surprised |-> {"surprised"}, sad |-> {"sad", "grumpy", "error"},
               dizzy |-> {"dizzy"}, sleepy |-> {"sleepy"}]
CrabMoods == DOMAIN MoodGroups
Moods == UNION {MoodGroups[c] : c \in CrabMoods}
\* words: The crab's expression is the group containing the face's expression.
CrabOf(m) == CHOOSE c \in CrabMoods : m \in MoodGroups[c]

\* words: Display precedence is celebration, sleep, listening, then the mood correspondence.
Face == IF endedWell THEN "happy" ELSE IF ~working /\ rested THEN "sleepy" ELSE mood
Crab == IF endedWell THEN "happy" ELSE IF ~working /\ rested THEN "sleepy"
        ELSE IF asking \/ ~working THEN "listening" ELSE CrabOf(mood)
Moving == ~endedWell /\ working

\* words: Display inputs may be any independent observations; this does not model their producer.
Init == /\ mood \in Moods /\ asking \in BOOLEAN /\ working \in BOOLEAN
        /\ endedWell \in BOOLEAN /\ rested \in BOOLEAN
\* code: ui/src/avatar/pals.ts:60
\* words: The display may receive any replacement observation.
Observe == /\ mood' \in Moods /\ asking' \in BOOLEAN /\ working' \in BOOLEAN
           /\ endedWell' \in BOOLEAN /\ rested' \in BOOLEAN
Next == Observe

\* words: Displayed expressions are valid, resting never moves, and celebration and sleep agree for both faces.
Safe == /\ Init /\ Face \in Moods /\ Crab \in CrabMoods
        /\ (~working => ~Moving)
        /\ (endedWell => Face = "happy" /\ Crab = "happy" /\ ~Moving)
        /\ (~endedWell /\ ~working /\ rested => Face = "sleepy" /\ Crab = "sleepy" /\ ~Moving)
        /\ (~endedWell /\ ~(~working /\ rested) /\ (asking \/ ~working) => Crab = "listening")
        /\ (~endedWell /\ working /\ ~asking => Crab = CrabOf(mood))

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Face, Crab, Moving, CrabOf, Moods, CrabMoods, MoodGroups

THEOREM ObserveSafety == Safe /\ Observe => Safe'
BY DEF Safe, Observe, Init, Face, Crab, Moving, CrabOf, Moods, CrabMoods, MoodGroups
====
