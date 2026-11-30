---- MODULE ReviewStory ----
\* models: ui/src/features/review/story/story.ts
EXTENDS Naturals, TLC
VARIABLES step, seen, away
\* words: A fixed three-step story is the bounded example.
Steps == 0..2
\* words: Remember the current step, seen steps and whether focus left the story.
vars == <<step, seen, away>>
\* words: The story initially opens at the first step.
Init == step = 0 /\ seen = {0} /\ away = FALSE
\* code: ui/src/features/review/story/story.ts:106
\* words: Visiting a step marks it seen and clears the detour.
Visit == \E i \in Steps: /\ step' = i /\ seen' = seen \cup {i} /\ away' = FALSE
\* code: ui/src/features/review/story/story.ts:125
\* words: Focusing an outside node keeps the remembered step.
Detour == /\ away' = TRUE /\ UNCHANGED <<step, seen>>
\* code: ui/src/features/review/story/story.ts:151
\* words: Returning to the story preserves the remembered step.
Return == /\ away /\ away' = FALSE /\ UNCHANGED <<step, seen>>
\* code: ui/src/features/review/story/story.ts:92
\* words: Reopening starts at the first step and retains seen marks for a fixed story.
Reopen == /\ step' = 0 /\ seen' = seen \cup {0} /\ away' = FALSE
\* words: The passive navigation transitions are visits, detours, returns and reopening.
Next == Visit \/ Detour \/ Return \/ Reopen
\* words: The remembered step is always valid and marked seen.
Inv == step \in Steps /\ seen \subseteq Steps /\ step \in seen /\ away \in BOOLEAN
\* words: The model starts with the first step and follows navigation transitions.
Spec == Init /\ [][Next]_vars
THEOREM StartSafe == Init => Inv
BY DEF Init, Inv, Steps
THEOREM PreserveSafe == Inv /\ Next => Inv'
BY DEF Inv, Next, Visit, Detour, Return, Reopen, Steps
====
