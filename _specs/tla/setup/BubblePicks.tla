---- MODULE BubblePicks ----
EXTENDS Sequences, TLAPS
\* models: ui/src/features/onboarding/picks.ts
VARIABLES picks, button
vars == <<picks, button>>
Options == {"a", "b"}
Orders == {<<>>, <<"a">>, <<"b">>, <<"a", "b">>, <<"b", "a">>}
\* words: No selected bubbles and the skip button at first.
Init == picks = <<>> /\ button = "skip"
\* words: Toggling a bubble inserts it at the end or removes it without reordering the others.
ToggleOf(p, o) == CASE p = <<>> -> <<o>>
                    [] p = <<o>> -> <<>>
                    [] p = <<"a">> -> <<"a", "b">>
                    [] p = <<"b">> -> <<"b", "a">>
                    [] o = "a" -> <<"b">>
                    [] OTHER -> <<"a">>
\* words: The button follows the new selection.
\* code: ui/src/features/onboarding/picks.ts:28
Toggle == \E o \in Options:
            /\ picks' = ToggleOf(picks, o)
            /\ button' = IF picks' = <<>> THEN "skip" ELSE "continue"
Next == Toggle
Spec == Init /\ [][Next]_vars
\* words: The selected sequence contains distinct options and Continue appears exactly when nonempty.
Safe == /\ picks \in Orders
        /\ button = IF picks = <<>> THEN "skip" ELSE "continue"
THEOREM Init => Safe
BY DEF Init, Safe, Orders
THEOREM Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Toggle, ToggleOf, Orders, Options, vars
====
