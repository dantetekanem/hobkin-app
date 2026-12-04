---- MODULE WebsitePet ----
\* models: external hobkin.dev/boot.js, external hobkin.dev/main.js
VARIABLES stored, shown

\* words: The website supports four pets, independently of the client's five choices.
Pets == {"round", "ears", "antenna", "sprout"}
Stored == Pets \cup {"missing", "unknown"}
\* words: A missing or unknown preference displays Ears.
Normalize(p) == IF p \in Pets THEN p ELSE "ears"
\* words: The header cycles through the four choices in sheet order.
After(p) == CASE p = "round" -> "ears" [] p = "ears" -> "antenna"
                 [] p = "antenna" -> "sprout" [] OTHER -> "round"

\* words: Boot reads storage before the page is rendered.
Init == /\ stored \in Stored /\ shown = Normalize(stored)
\* code: hobkin.dev/main.js:159
\* words: Choosing a named pet updates the displayed and stored preference.
Pick == \E p \in Pets : /\ stored' = p /\ shown' = p
\* code: hobkin.dev/main.js:164
\* words: The header advances the current pet and saves the result.
Cycle == /\ shown' = After(shown) /\ stored' = shown'
\* code: hobkin.dev/boot.js:18
\* words: Reload reads the existing storage again.
Reload == /\ UNCHANGED stored /\ shown' = Normalize(stored)
Next == Pick \/ Cycle \/ Reload

\* words: The shown choice is valid and agrees with the normalized stored preference.
Safe == /\ stored \in Stored /\ shown = Normalize(stored) /\ shown \in Pets

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Stored, Pets, Normalize
THEOREM PickSafety == Safe /\ Pick => Safe'
BY DEF Safe, Pick, Stored, Pets, Normalize
THEOREM CycleSafety == Safe /\ Cycle => Safe'
BY DEF Safe, Cycle, After, Stored, Pets, Normalize
THEOREM ReloadSafety == Safe /\ Reload => Safe'
BY DEF Safe, Reload, Stored, Pets, Normalize
====
