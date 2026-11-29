---- MODULE PetChoice ----
\* models: ui/src/avatar/pets.ts, ui/src/avatar/use-pet.ts, ui/src/features/settings/store.ts
VARIABLES saved, choice

\* words: The four art choices and the fifth, nondecorative choice.
Pets == {"round", "ears", "antenna", "sprout"}
Choices == Pets \cup {"none"}
Stored == Choices \cup {"missing", "unknown"}

\* words: Missing or unrecognized storage displays Ears.
Normalize(p) == IF p \in Choices THEN p ELSE "ears"
\* words: Setup always has a character.
Setup(p) == IF p = "none" THEN "ears" ELSE p
\* words: A normal face is a pet, a tinted dot or no decoration.
Drawing(p, tint) == IF p # "none" THEN "pet" ELSE IF tint THEN "dot" ELSE "nothing"

\* words: On opening, any supported or legacy storage value is normalized.
Init == /\ saved \in Stored /\ choice = Normalize(saved)
\* code: ui/src/features/settings/store.ts:194
\* words: Selecting a tile saves and displays the same choice.
Select == \E p \in Choices : /\ saved' = p /\ choice' = p
\* code: ui/src/avatar/use-pet.ts:5
\* words: Reload observes the normalized stored value.
Reload == /\ UNCHANGED saved /\ choice' = Normalize(saved)
Next == Select \/ Reload

\* words: The settings and setup boundary remains coherent for every stored choice.
Safe == /\ saved \in Stored /\ choice = Normalize(saved)
        /\ choice \in Choices /\ Setup(choice) \in Pets
        /\ (choice = "none" => /\ Drawing(choice, TRUE) = "dot"
                                /\ Drawing(choice, FALSE) = "nothing"
                                /\ Setup(choice) = "ears")

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Normalize, Stored, Choices, Pets, Setup, Drawing

THEOREM SelectionSafety == Safe /\ Select => Safe'
BY DEF Safe, Select, Normalize, Stored, Choices, Pets, Setup, Drawing

THEOREM ReloadSafety == Safe /\ Reload => Safe'
BY DEF Safe, Reload, Normalize, Stored, Choices, Pets, Setup, Drawing
====
