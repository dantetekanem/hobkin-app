---- MODULE HomeStackSelection ----
\* models: ui/src/features/home/stack-selection.ts, ui/src/features/home/Stage.tsx
EXTENDS Sequences, TLC, TLAPS
VARIABLES cards, picked
vars == <<cards, picked>>
Ids == {"A", "B"}
Lists == {<<>>, <<"A">>, <<"B">>, <<"A", "B">>, <<"B", "A">>}
\* words: A current manual choice wins, otherwise the first ranked card wins.
Visible == IF picked \in {cards[i]: i \in DOMAIN cards} THEN picked
           ELSE IF cards = <<>> THEN "none" ELSE Head(cards)
\* words: Home starts with no cards or manual selection.
Init == cards = <<>> /\ picked = "none"
\* code: ui/src/features/home/Stage.tsx:191
\* words: New ranked cards arrive and a missing choice is cleared.
Refresh == \E next \in Lists:
    /\ cards' = next
    /\ picked' = IF picked \in {next[i]: i \in DOMAIN next} THEN picked ELSE "none"
\* code: ui/src/features/home/Stage.tsx:209
\* words: A manual turn chooses a card that is present.
Pick == \E id \in {cards[i]: i \in DOMAIN cards}: picked' = id /\ UNCHANGED cards
\* code: ui/src/features/home/Stage.tsx:203
\* words: The thirty second hold expires and relinquishes selection.
Expire == picked # "none" /\ picked' = "none" /\ UNCHANGED cards
\* words: Home refreshes, selects or expires a manual choice.
Next == Refresh \/ Pick \/ Expire
\* words: Cards and selections remain within the bounded identity space.
TypeOK == cards \in Lists /\ picked \in Ids \cup {"none"}
\* words: Every visible card belongs to the current list, or the list is empty.
Safe == IF cards = <<>> THEN Visible = "none" ELSE Visible \in {cards[i]: i \in DOMAIN cards}
\* words: The stack starts empty and follows the permitted transitions.
Spec == Init /\ [][Next]_vars
\* words: Initialization establishes the bounded state.
THEOREM InitialType == Init => TypeOK
BY SMT DEF Init, TypeOK, Lists, Ids
\* words: Each action preserves the bounded state.
THEOREM StepType == TypeOK /\ Next => TypeOK'
BY SMT DEF TypeOK, Next, Refresh, Pick, Expire, Lists, Ids
\* words: The displayed identity is safe in every bounded state.
THEOREM DisplaySafety == TypeOK => Safe
BY SMT DEF TypeOK, Safe, Visible, Lists, Ids, Head
====
