---- MODULE LoadedSkillsDisplay ----
\* models: ui/src/features/agent-activity/skills.ts
EXTENDS TLC
VARIABLES names, visible, count
vars == <<names, visible, count>>
\* words: The small display can contain neither, either, or both names in first-seen order.
Lists == {<<>>, <<"a">>, <<"b">>, <<"a","b">>, <<"b","a">>}
\* words: The count is the number of displayed names.
Count(n) == CASE n = <<>> -> 0 [] n \in {<<"a">>, <<"b">>} -> 1 [] OTHER -> 2
\* words: The initially empty display has no label.
Init == /\ names = <<>> /\ visible = FALSE /\ count = 0
\* code: ui/src/features/agent-activity/skills.ts:62
\* words: An already classified display name is included once, in first-seen order.
AddA == /\ names' = CASE names = <<>> -> <<"a">> [] names = <<"b">> -> <<"b","a">> [] OTHER -> names
        /\ count' = Count(names') /\ visible' = TRUE
\* code: ui/src/features/agent-activity/skills.ts:62
\* words: A second distinct name follows the first.
AddB == /\ names' = CASE names = <<>> -> <<"b">> [] names = <<"a">> -> <<"a","b">> [] OTHER -> names
        /\ count' = Count(names') /\ visible' = TRUE
\* code: ui/src/features/agent-activity/skills.ts:62
\* words: Entries with no display name leave the display unchanged.
Ignore == UNCHANGED vars
\* words: The display receives classified observations only.
Next == AddA \/ AddB \/ Ignore
\* words: Names are unique, and the label is visible exactly when there are names.
Invariant == /\ names \in Lists /\ count = Count(names) /\ visible = (names # <<>>)
\* words: The display starts empty and follows the observation actions.
Spec == Init /\ [][Next]_vars
THEOREM Init => Invariant
BY DEF Init, Invariant, Lists, Count
THEOREM Invariant /\ Next => Invariant'
BY DEF Invariant, Next, AddA, AddB, Ignore, vars, Lists, Count
====
