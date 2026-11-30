---- MODULE ReviewStoryHistory ----
\* models: ui/src/features/review/story/history.ts
EXTENDS TLC
VARIABLES current, behind, ahead
\* words: Three places and one retained history slot abstract the most recent jump.
Places == {0, 1, 2}
Slots == Places \cup {"none"}
\* words: The state tracks the current place, last jump and redo destination.
vars == <<current, behind, ahead>>
\* words: The story opens at its first place without history.
Init == current = 0 /\ behind = "none" /\ ahead = "none"
\* code: ui/src/features/review/story/history.ts:28
\* words: Jumping to another place remembers the old place and clears redo.
Jump == /\ current' \in Places \ {current} /\ behind' = current /\ ahead' = "none"
\* code: ui/src/features/review/story/history.ts:33
\* words: Back restores the remembered place and saves the one it left.
Back == /\ behind # "none" /\ current' = behind /\ behind' = "none" /\ ahead' = current
\* code: ui/src/features/review/story/history.ts:39
\* words: Forward restores redo and remembers the place just left.
Forward == /\ ahead # "none" /\ current' = ahead /\ ahead' = "none" /\ behind' = current
\* words: A history transition is one of the three jump actions.
Next == Jump \/ Back \/ Forward
\* words: The current place exists and both history slots refer to places or are empty.
Inv == current \in Places /\ behind \in Slots /\ ahead \in Slots
\* words: The bounded history follows jump and replay actions.
Spec == Init /\ [][Next]_vars
THEOREM InitialSafe == Init => Inv
BY DEF Init, Inv, Places, Slots
THEOREM PreserveSafe == Inv /\ Next => Inv'
BY DEF Inv, Next, Jump, Back, Forward, Places, Slots
====
