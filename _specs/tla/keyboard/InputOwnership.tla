---- MODULE InputOwnership ----
\* models: ui/src/app/key-map.ts
VARIABLES key, empty, prevented, result

\* words: Start before any key is routed in an unobstructed message input on a menu screen.
Init == key = "Left" /\ empty = TRUE /\ prevented = FALSE /\ result = "none"

\* code: ui/src/app/key-map.ts:181
\* words: An empty input hands Down to the agents; other arrows remain with the input.
Arrow ==
    /\ key' \in {"Left", "Right", "Down"}
    /\ empty' \in BOOLEAN
    /\ prevented' = FALSE
    /\ result' = IF key' = "Down" /\ empty' THEN "agents" ELSE "none"

\* code: ui/src/app/key-map.ts:249
\* words: Escape on the menu input stays there, including when another handler consumed it.
Escape ==
    /\ key' = "Escape"
    /\ empty' \in BOOLEAN
    /\ prevented' \in BOOLEAN
    /\ result' = "none"

\* words: Only these input routing decisions are modeled.
Next == Arrow \/ Escape

\* words: Only an unconsumed Down on an empty input may enter the agents.
Safe == result = "agents" => key = "Down" /\ empty /\ ~prevented

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe

THEOREM ArrowSafety == Arrow => Safe'
BY DEF Arrow, Safe

THEOREM EscapeSafety == Escape => Safe'
BY DEF Escape, Safe
====
