---- MODULE PetMotion ----
\* models: ui/src/avatar/pets.ts, ui/src/avatar/face-motion.ts
EXTENDS PetChoice
VARIABLES preference, reduced, small

\* words: The three movement settings and the default before the page is marked.
Preferences == {"still", "system", "lively", "unmarked"}
\* words: Lively overrides the system preference; otherwise reduced motion holds still.
Movement(p, r) == IF p = "lively" THEN "loops"
                  ELSE IF p = "still" \/ r THEN "still" ELSE "change"
\* words: The motion projection for a decorative face, abstracting its mood-specific pose.
Parts == choice # "none" /\ Movement(preference, reduced) # "still" /\ ~small
Whole == choice # "none" /\ Movement(preference, reduced) # "still" /\ small

\* words: A window starts with any valid pet choice and movement preference.
MotionInit == /\ Init /\ preference \in Preferences /\ reduced \in BOOLEAN /\ small \in BOOLEAN
\* code: ui/src/features/settings/store.ts:194
\* words: Selecting a pet changes only its choice, not the movement preference.
Pick == Select /\ UNCHANGED <<preference, reduced, small>>
\* code: ui/src/avatar/face-motion.ts:32
\* words: Changing the movement preference or the face size leaves pet storage untouched.
Project == /\ UNCHANGED <<saved, choice>>
           /\ preference' \in Preferences /\ reduced' \in BOOLEAN /\ small' \in BOOLEAN
\* code: ui/src/avatar/use-pet.ts:5
\* words: Reloading the pet choice preserves the movement projection inputs.
Refresh == Reload /\ UNCHANGED <<preference, reduced, small>>
MotionNext == Pick \/ Project \/ Refresh

\* words: The settings and motion projections agree: no decorative pet or still face can animate, and parts and whole motion never coexist.
Joint == /\ Safe /\ preference \in Preferences /\ reduced \in BOOLEAN /\ small \in BOOLEAN
         /\ ((choice = "none" \/ Movement(preference, reduced) = "still") => ~Parts /\ ~Whole)
         /\ ~(Parts /\ Whole)
         /\ (Parts => ~small) /\ (Whole => small)

THEOREM InitialJoint == MotionInit => Joint
BY DEF MotionInit, Init, Joint, Safe, Normalize, Stored, Choices, Pets, Setup, Drawing, Preferences, Movement, Parts, Whole

THEOREM PickJoint == Joint /\ Pick => Joint'
BY DEF Pick, Select, Joint, Safe, Normalize, Stored, Choices, Pets, Setup, Drawing, Preferences, Movement, Parts, Whole

THEOREM ProjectJoint == Joint /\ Project => Joint'
BY DEF Project, Joint, Safe, Preferences, Movement, Parts, Whole

THEOREM RefreshJoint == Joint /\ Refresh => Joint'
BY DEF Refresh, Reload, Joint, Safe, Normalize, Stored, Choices, Pets, Setup, Drawing, Preferences, Movement, Parts, Whole
====
