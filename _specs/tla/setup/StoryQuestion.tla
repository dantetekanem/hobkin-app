---- MODULE StoryQuestion ----
EXTENDS Naturals, TLAPS
\* models: ui/src/features/onboarding/story.ts
\* words: A one-bubble question asks immediately. A longer question first shows its explanation.
VARIABLES line, last, answered
vars == <<line, last, answered>>
Init == line = 0 /\ last \in 0..2 /\ answered = FALSE
\* code: ui/src/features/onboarding/story.ts:853
On == /\ ~answered /\ line < last /\ line' = line + 1 /\ UNCHANGED <<answered, last>>
\* code: ui/src/features/onboarding/story.ts:847
Back == /\ ~answered /\ line > 0 /\ line' = line - 1 /\ UNCHANGED <<answered, last>>
\* words: A supplied answer advances to the next beat, ending this local trace.
\* code: ui/src/features/onboarding/story.ts:857
Answer == /\ ~answered /\ answered' = TRUE /\ line' = last + 1 /\ UNCHANGED last
Next == On \/ Back \/ Answer
Spec == Init /\ [][Next]_vars
\* words: No number of clicks through the explanations can bypass a required question.
Safe == /\ last \in 0..2 /\ line \in 0..(last+1) /\ answered \in BOOLEAN
        /\ (line = last+1 <=> answered)
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, On, Back, Answer, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
