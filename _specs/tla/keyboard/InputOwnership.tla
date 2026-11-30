---- MODULE InputOwnership ----
\* models: ui/src/app/key-map.ts
VARIABLES key, empty, prevented, result, zone

\* words: Start before any key is routed in an unobstructed message input on a menu screen.
Init == key = "Left" /\ empty = TRUE /\ prevented = FALSE /\ result = "none" /\ zone = "input"

\* code: ui/src/app/key-map.ts:181
\* words: An empty input hands Down to the agents; other arrows remain with the input.
Arrow ==
    /\ zone' = "input"
    /\ key' \in {"Left", "Right", "Down"}
    /\ empty' \in BOOLEAN
    /\ prevented' = FALSE
    /\ result' = IF key' = "Down" /\ empty' THEN "agents" ELSE "none"

\* code: ui/src/app/key-map.ts:249
\* words: Escape on the menu input stays there, including when another handler consumed it.
Escape ==
    /\ zone' = "input"
    /\ key' = "Escape"
    /\ empty' \in BOOLEAN
    /\ prevented' \in BOOLEAN
    /\ result' = "none"

\* code: ui/src/app/key-map.ts:181
\* words: On the unobstructed GitHub canvas, bare navigation keys belong to the local control, not the frame.
GitHubCanvas == /\ zone' = "github"
                /\ key' \in {"Left", "Right", "Home", "End", "Down", "Up"}
                /\ empty' \in BOOLEAN /\ prevented' = FALSE /\ result' = "none"

\* words: Only these input routing decisions are modeled.
Next == Arrow \/ Escape \/ GitHubCanvas

\* words: Only an unconsumed Down on an empty input may enter the agents.
Safe == /\ (result = "agents" => zone = "input" /\ key = "Down" /\ empty /\ ~prevented)
        /\ (zone = "github" => result = "none")

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe

THEOREM ArrowSafety == Arrow => Safe'
BY DEF Arrow, Safe

THEOREM EscapeSafety == Escape => Safe'
BY DEF Escape, Safe

THEOREM GitHubCanvasSafety == GitHubCanvas => Safe'
BY DEF GitHubCanvas, Safe
====
