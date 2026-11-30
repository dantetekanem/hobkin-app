---- MODULE MovementPreference ----
EXTENDS TLAPS
\* models: ui/src/app/still-rule.ts
VARIABLES movement, mac, still

\* words: The setting either overrides or follows the Mac's reduced motion preference.
Choices == {"still", "lively", "system"}
\* words: The displayed motion preference follows the explicit setting first.
Held(m, r) == m = "still" \/ (m = "system" /\ r)
\* words: Initially the setting follows the Mac with reduced motion off.
Init == movement = "system" /\ mac = FALSE /\ still = Held(movement, mac)
\* code: ui/src/app/still-rule.ts:7
\* words: Observe either preference changing and recompute whether travel is held.
Observe(m, r) == movement' = m /\ mac' = r /\ still' = Held(m, r)
\* words: Both preferences can change independently.
Next == \E m \in Choices, r \in BOOLEAN : Observe(m, r)
\* words: Explicit still always holds, lively never holds, and system follows the Mac.
Safety == (movement = "still" => still) /\ (movement = "lively" => ~still) /\ (movement = "system" => still = mac)
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, Held
THEOREM StepSafety == Next => Safety'
BY SMT DEF Next, Observe, Safety, Held, Choices
====
