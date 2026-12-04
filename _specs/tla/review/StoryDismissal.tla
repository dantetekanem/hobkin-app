---- MODULE StoryDismissal ----
\* models: ui/src/features/work/story-store.ts, ui/src/features/review/panel/StoryPlace.tsx
EXTENDS Naturals
VARIABLES active
\* words: Initially there is no visible story.
Init == active = FALSE
\* code: ui/src/features/work/story-store.ts:28
\* words: The user starts a nonempty story.
Start == ~active /\ active' = TRUE
\* code: ui/src/features/work/story-store.ts:39
\* words: Stop hides the current story display.
Stop == active /\ active' = FALSE
\* code: ui/src/features/work/story-store.ts:45
\* words: Leaving the current review without a verdict hides its story.
LeaveCurrent == active /\ active' = FALSE
\* code: ui/src/features/work/story-store.ts:45
\* words: Leaving some other review does not change the display.
LeaveOther == active /\ UNCHANGED active
\* words: These are user-controlled display changes only.
Next == Start \/ Stop \/ LeaveCurrent \/ LeaveOther
\* words: The story display has either an active or inactive state.
Correct == active \in BOOLEAN
vars == <<active>>
\* words: The display may change or stay unchanged.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Correct
BY DEF Init, Correct
THEOREM Preservation == Correct /\ [Next]_vars => Correct'
BY DEF Correct, Next, Start, Stop, LeaveCurrent, LeaveOther, vars
THEOREM Dismisses == Stop \/ LeaveCurrent => ~active'
BY DEF Stop, LeaveCurrent
THEOREM OtherDoesNotDismiss == LeaveOther => active' = active
BY DEF LeaveOther
====
