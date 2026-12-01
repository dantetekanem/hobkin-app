---- MODULE FinishedRowKeys ----
EXTENDS TLAPS
\* models: ui/src/features/work/change-row.ts, ui/src/features/work/ChangeRow.tsx
VARIABLES opened, effect

\* words: A normal non-bare row starts closed with no key effect.
Init == opened = FALSE /\ effect = "none"

\* code: ui/src/features/work/change-row.ts:62
\* words: A key intended for a nested control has no row effect.
Control == effect' = "none" /\ UNCHANGED opened

\* code: ui/src/features/work/ChangeRow.tsx:140
\* words: Space on the row toggles its expansion.
Space == effect' = "toggle" /\ opened' = ~opened

\* code: ui/src/features/work/ChangeRow.tsx:139
\* words: Enter requests review without toggling expansion.
Enter == effect' = "review" /\ UNCHANGED opened

\* words: Each key is handled by its owner.
Next == Control \/ Space \/ Enter

\* words: Expansion and the last key effect remain well typed.
Safety == opened \in BOOLEAN /\ effect \in {"none", "toggle", "review"}

\* words: Initialization establishes safety.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety

\* words: Every key preserves safety.
THEOREM PreserveSafety == Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Control, Space, Enter

\* words: Only a toggle changes expansion.
THEOREM NoOtherToggle == Next /\ effect' # "toggle" => opened' = opened
BY SMT DEF Next, Control, Space, Enter

\* words: Nested control keys neither request review nor toggle.
THEOREM ControlIsolation == Control => effect' = "none" /\ opened' = opened
BY SMT DEF Control
====
