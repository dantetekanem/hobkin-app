---- MODULE StoryQuestion ----
EXTENDS Naturals, TLAPS
\* models: ui/src/features/onboarding/story.ts
VARIABLES line, answered
vars == <<line, answered>>
\* words: The bounded question begins at its first bubble with an empty back trail.
Init == line = 0 /\ answered = FALSE
\* words: Going on shows the second bubble but cannot leave the question.
\* code: ui/src/features/onboarding/story.ts:868
On == /\ ~answered /\ line = 0 /\ line' = 1 /\ UNCHANGED answered
\* words: Back returns from the second bubble to the first.
\* code: ui/src/features/onboarding/story.ts:862
Back == /\ ~answered /\ line = 1 /\ line' = 0 /\ UNCHANGED answered
\* words: A supplied answer advances to the next beat, ending this local trace.
\* code: ui/src/features/onboarding/story.ts:873
Answer == /\ ~answered /\ answered' = TRUE /\ line' = 2
\* words: A local question trace allows only these three moves or stuttering.
Next == On \/ Back \/ Answer
Spec == Init /\ [][Next]_vars
\* words: The next beat is reachable exactly when a supplied answer has advanced the question.
Safe == /\ line \in 0..2 /\ answered \in BOOLEAN /\ (line = 2 <=> answered)
THEOREM Init => Safe
BY DEF Init, Safe
THEOREM Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, On, Back, Answer, vars
====
