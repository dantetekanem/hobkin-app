---- MODULE NewProjectKeys ----
EXTENDS TLAPS
\* models: ui/src/features/work/new-project.ts
VARIABLES key, modified, repeat, handled, typing, opens

\* words: No key has opened the popup initially.
Init == /\ key = "other" /\ modified = FALSE /\ repeat = FALSE
        /\ handled = FALSE /\ typing = FALSE /\ opens = FALSE

\* code: ui/src/features/work/new-project.ts:164
\* words: Only an unmodified unconsumed N outside a field can open the project popup.
Press == /\ key' \in {"n", "other"} /\ modified' \in BOOLEAN /\ repeat' \in BOOLEAN
         /\ handled' \in BOOLEAN /\ typing' \in BOOLEAN
         /\ opens' = (key' = "n" /\ ~modified' /\ ~repeat' /\ ~handled' /\ ~typing')

\* words: The modeled keyboard input is a single press at a time.
Next == Press

\* words: Opening cannot steal a modified, repeated, consumed or typing key.
Safety == opens => key = "n" /\ ~modified /\ ~repeat /\ ~handled /\ ~typing

\* words: The initial state has not stolen input.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety

\* words: Every keypress preserves the input ownership guard.
THEOREM PreserveSafety == Next => Safety'
BY SMT DEF Next, Press, Safety
====
