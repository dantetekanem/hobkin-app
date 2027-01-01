---- MODULE InputOwnership ----
\* models: ui/src/app/key-map.ts ui/src/app/function-key-guard.ts ui/src/features/onboarding/tale-keys.ts ui/src/features/onboarding/Storyteller.tsx
\* words: Navigation is not text. A leaked AppKit key may exist in the field only before input capture, never in the draft.
EXTENDS TLAPS
VARIABLES key, empty, prevented, result, zone, raw, draft
vars == <<key, empty, prevented, result, zone, raw, draft>>
Sides == {"Left", "Right"}

Init == /\ key = "Left" /\ empty = TRUE /\ prevented = FALSE /\ result = "none" /\ zone = "input"
        /\ raw = FALSE /\ draft = FALSE

\* A new press sees a settled field. raw and draft denote a leaked code, not other text.
Press == /\ result \notin {"inserted", "captured"} /\ UNCHANGED <<raw, draft>>
         /\ empty' \in BOOLEAN

\* code: ui/src/app/key-map.ts:215
\* words: An empty input hands Down to the agents. Other arrows stay in the input.
Arrow == /\ Press /\ zone' = "input" /\ key' \in Sides \cup {"Down"}
         /\ prevented' = FALSE /\ result' = IF key' = "Down" /\ empty' THEN "agents" ELSE "none"

\* code: ui/src/app/key-map.ts:285
\* words: Escape on the menu input stays there, including when another handler consumed it.
Escape == /\ Press /\ zone' = "input" /\ key' = "Escape"
          /\ prevented' \in BOOLEAN /\ result' = "none"

\* code: ui/src/app/key-map.ts:216
\* words: On the unobstructed GitHub canvas, navigation belongs to the local control, not the frame.
GitHubCanvas == /\ Press /\ zone' = "github"
                /\ key' \in {"Left", "Right", "Home", "End", "Down", "Up"}
                /\ prevented' = FALSE /\ result' = "none"

\* code: ui/src/features/onboarding/Storyteller.tsx:1018
\* words: A visible pair outside an editor receives focus, not a press or an answer.
Pair == /\ Press /\ zone' = "pair" /\ key' \in Sides
        /\ prevented' = TRUE /\ result' = IF key' = "Left" THEN "focusLeft" ELSE "focusRight"

Horizontal == /\ zone = "input" /\ key \in Sides /\ result = "none" /\ ~prevented
\* code: ui/src/app/function-key-guard.ts:70
\* words: A plain outward arrow at a collapsed edge has no native movement to perform.
Edge == /\ Horizontal /\ prevented' = TRUE /\ result' = "edge"
        /\ UNCHANGED <<key, empty, zone, raw, draft>>

\* code: ui/src/app/function-key-guard.ts:74
\* words: A cancelable beforeinput carrying a function key can also stop insertion.
Before == /\ Horizontal /\ prevented' = TRUE /\ result' = "blocked"
          /\ UNCHANGED <<key, empty, zone, raw, draft>>

\* code: ui/src/app/function-key-guard.ts:30
\* words: Model a missing or non-cancellable beforeinput; the field has a code at the insertion point.
Leak == /\ Horizontal /\ raw' = TRUE /\ result' = "inserted"
        /\ UNCHANGED <<key, empty, zone, prevented, draft>>

\* code: ui/src/app/function-key-guard.ts:68
\* words: The document repairs the insertion before the application's handlers.
Capture == /\ result = "inserted" /\ raw' = FALSE /\ result' = "captured"
           /\ UNCHANGED <<key, empty, zone, prevented, draft>>

\* code: ui/src/features/chat/Composer.tsx:365
\* words: A draft takes exactly the field React sees.
Read == /\ result = "captured" /\ draft' = raw /\ result' = "read"
        /\ UNCHANGED <<key, empty, zone, prevented, raw>>

Next == Arrow \/ Escape \/ GitHubCanvas \/ Pair \/ Edge \/ Before \/ Leak \/ Capture \/ Read
Spec == Init /\ [][Next]_vars
Safe == /\ (result = "agents" => zone = "input" /\ key = "Down" /\ empty /\ ~prevented)
        /\ (zone = "github" => result = "none")
        /\ (zone = "pair" => prevented /\ key \in Sides /\
              result = (IF key = "Left" THEN "focusLeft" ELSE "focusRight"))
        /\ (result \in {"inserted", "captured"} => zone = "input")
        /\ (raw <=> result = "inserted") /\ ~draft

THEOREM InitialSafety == Init => Safe
BY SMT DEF Init, Safe
THEOREM ArrowSafety == Safe /\ Arrow => Safe'
BY SMT DEF Safe, Arrow, Press, Sides
THEOREM EscapeSafety == Safe /\ Escape => Safe'
BY SMT DEF Safe, Escape, Press
THEOREM GitHubCanvasSafety == Safe /\ GitHubCanvas => Safe'
BY SMT DEF Safe, GitHubCanvas, Press
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, vars, Next, Press, Arrow, Sides, Escape, GitHubCanvas, Pair, Horizontal, Edge, Before, Leak, Capture, Read
THEOREM Preserved == Spec => []Safe
BY InitialSafety, Step, PTL DEF Spec
====
