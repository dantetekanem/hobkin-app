---- MODULE StorySeenRail ----
EXTENDS TLAPS
\* models: ui/src/features/review/story/story.ts, ui/src/features/review/story/pager.ts
VARIABLES current, seen, rail
vars == <<current, seen, rail>>
\* words: Three stable step identities in a fixed story.
Steps == {"first", "second", "third"}
\* words: The rail fills exactly the seen steps, including the current one.
Safe == /\ seen \subseteq Steps /\ current \in seen /\ rail = seen
\* words: Opening marks the first step seen.
Init == /\ current = "first" /\ seen = {"first"} /\ rail = seen
\* code: ui/src/features/review/story/story.ts:111
\* code: ui/src/features/review/story/pager.ts:42
\* words: Visiting a step adds its mark to the rail without forgetting any previous marks.
Visit == \E s \in Steps: /\ current' = s /\ seen' = seen \cup {s} /\ rail' = seen'
\* code: ui/src/features/review/story/story.ts:98
\* words: Opening again returns to the first step and retains seen marks.
Reopen == /\ current' = "first" /\ seen' = seen \cup {"first"} /\ rail' = seen'
Next == Visit \/ Reopen
Spec == Init /\ [][Next]_vars
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe, Steps
THEOREM PreserveRail == Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Visit, Reopen, Steps, vars
====
