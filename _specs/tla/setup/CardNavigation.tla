---- MODULE CardNavigation ----
\* models: ui/src/features/onboarding/CardsScreen.tsx, ui/src/features/onboarding/RoutineCard.tsx
\* words: Left, Right and More bring a target into the committed row before moving the keyboard to it.
EXTENDS Integers, TLAPS
VARIABLES fit, first, count, focused, request, phase
vars == <<fit, first, count, focused, request, phase>>

Buttons == {"keep", "change", "drop"}
NoFocus == <<-1, "keep">>
NoRequest == <<-1, "keep", 0>>
Visible(i) == first <= i /\ i < first + fit /\ i < count
FirstFor(i) == IF i < first THEN i ELSE IF i >= first + fit THEN i - fit + 1 ELSE first

\* Three starters and one extra card, with one or two cards fitting in the row.
Init == /\ fit \in 1..2 /\ first = 0 /\ count = 3
        /\ focused = <<0, "keep">> /\ request = NoRequest /\ phase = "ready"

\* Tab or the pointer can change the button that an arrow starts from.
\* code: ui/src/features/onboarding/RoutineCard.tsx:161
ChooseButton(button) == /\ phase = "ready" /\ button \in Buttons \ {focused[2]}
                        /\ focused' = <<focused[1], button>>
                        /\ UNCHANGED <<fit, first, count, request, phase>>

\* code: ui/src/features/onboarding/CardsScreen.tsx:168
Arrow(by) == /\ phase = "ready" /\ focused[1] + by \in 0..(count - 1)
             /\ request' = <<focused[1] + by, focused[2], count>> /\ phase' = "requested"
             /\ UNCHANGED <<fit, first, count, focused>>

\* The More button had the keyboard, not a card; more cards mount in the same commit as the row moves.
\* code: ui/src/features/onboarding/CardsScreen.tsx:217
OpenMore == /\ phase = "ready" /\ count = 3
            /\ focused' = NoFocus /\ request' = <<count, "keep", 4>> /\ phase' = "requested"
            /\ UNCHANGED <<fit, first, count>>

\* The React commit removes inert from the destination and makes cards to its left inert.
\* code: ui/src/features/onboarding/CardsScreen.tsx:257
CommitRow == /\ phase = "requested" /\ first' = FirstFor(request[1]) /\ count' = request[3]
             /\ focused' = IF focused[1] < first' THEN NoFocus ELSE focused
             /\ phase' = "committed" /\ UNCHANGED <<fit, request>>

\* Layout effects run before the next keyboard event. An inert or unmounted target cannot take focus.
\* code: ui/src/features/onboarding/CardsScreen.tsx:135
Handoff == /\ phase = "committed"
           /\ focused' = IF Visible(request[1]) THEN <<request[1], request[2]>> ELSE focused
           /\ phase' = "ready" /\ request' = NoRequest /\ UNCHANGED <<fit, first, count>>

Next == \/ \E button \in Buttons: ChooseButton(button)
        \/ Arrow(-1) \/ Arrow(1) \/ OpenMore \/ CommitRow \/ Handoff
Spec == Init /\ [][Next]_vars

TakesRequestedButton == [][(phase = "committed" /\ phase' = "ready") =>
                           focused' = <<request[1], request[2]>>]_vars

TypeOK == /\ fit \in 1..2 /\ count \in 3..4 /\ first \in 0..(count - fit)
          /\ focused \in ((0..3) \X Buttons) \cup {NoFocus}
          /\ request \in ((0..3) \X Buttons \X (3..4)) \cup {NoRequest}
          /\ phase \in {"ready", "requested", "committed"}
ReadyFocus == phase = "ready" => Visible(focused[1]) /\ request = NoRequest
LegalRequest == phase = "requested" =>
    /\ request[1] \in 0..(request[3] - 1) /\ request[3] >= count
    /\ (focused = NoFocus \/ Visible(focused[1]))
CommittedTarget == phase = "committed" => Visible(request[1])
Safe == TypeOK /\ ReadyFocus /\ LegalRequest /\ CommittedTarget

THEOREM StartsSafe == Init => Safe
BY SMT DEF Init, Safe, TypeOK, ReadyFocus, LegalRequest, CommittedTarget, Visible, Buttons, NoRequest, NoFocus

THEOREM StaysSafe == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, TypeOK, ReadyFocus, LegalRequest, CommittedTarget, Visible, Buttons, NoRequest, NoFocus,
           Next, ChooseButton, Arrow, OpenMore, CommitRow, Handoff, FirstFor, vars

THEOREM AlwaysSafe == Spec => []Safe
BY StartsSafe, StaysSafe, PTL DEF Spec
====
