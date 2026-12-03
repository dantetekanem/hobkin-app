---- MODULE ChatFollow ----
\* models: ui/src/features/chat/follow.ts, ui/src/features/chat/use-pinned-scroll.ts
EXTENDS TLAPS
VARIABLES following, near, held, pressed
vars == <<following, near, held, pressed>>
\* words: The conversation starts following the newest message, at its end, with no row held and no press down.
Init == following = TRUE /\ near = TRUE /\ held = FALSE /\ pressed = FALSE
\* code: ui/src/features/chat/follow.ts:68
\* words: A wheel or key that reads up, a drag up, or the keyboard moving onto a message above stops following; the view may still be within reach of the end.
ReadUp == following' = FALSE /\ near' \in BOOLEAN /\ UNCHANGED <<held, pressed>>
\* code: ui/src/features/chat/follow.ts:97
\* words: Scrolling down follows again once it reaches the end; short of it, the view stays where the user put it.
ReadDown == /\ near' \in BOOLEAN /\ (following => near')
            /\ following' = (following \/ near') /\ UNCHANGED <<held, pressed>>
\* code: ui/src/features/chat/follow.ts:74
\* words: A key that reads down with the end within reach follows again, from the end.
KeyDown == near /\ following' = TRUE /\ near' = TRUE /\ UNCHANGED <<held, pressed>>
\* code: ui/src/features/chat/follow.ts:80
\* words: Asking for the newest message follows again at the end, and ends any drag or hold.
Jump == following' = TRUE /\ near' = TRUE /\ held' = FALSE /\ pressed' = FALSE
\* code: ui/src/features/chat/follow.ts:82
\* words: Opening or closing a row holds the view where the user reads it; the row may push the end away.
Unfold == following' = FALSE /\ held' = TRUE /\ near' \in BOOLEAN /\ UNCHANGED pressed
\* code: ui/src/features/chat/use-pinned-scroll.ts:129
\* words: Once the row settles, the view follows again, from the end, exactly when the end is within reach.
Settle == /\ held /\ held' = FALSE /\ UNCHANGED pressed
          /\ \E reach \in BOOLEAN : following' = reach /\ near' = reach
\* code: ui/src/features/chat/use-pinned-scroll.ts:118
\* words: New content below: a view that follows goes to the end, and one that does not stays where it is as the end moves away.
Grow == /\ IF following THEN near' = TRUE ELSE near' \in {FALSE, near}
        /\ UNCHANGED <<following, held, pressed>>
\* code: ui/src/features/chat/follow.ts:89
\* words: The box around the conversation changes size, or content above shrinks: a view that follows stays at the end, and one only nudged off it rejoins it unless a row holds it or a press is down.
Resize == /\ IF following \/ (near /\ ~held /\ ~pressed)
             THEN following' = TRUE /\ near' = TRUE
             ELSE following' = following /\ near' \in BOOLEAN
          /\ UNCHANGED <<held, pressed>>
\* code: ui/src/features/chat/follow.ts:108
\* words: Layout or the browser moves the view up without the user: a view that follows goes straight back to the end; under a press it is the user's drag, which stops following.
Drift == /\ following' = (following /\ ~pressed)
         /\ IF following' THEN near' = TRUE ELSE near' \in BOOLEAN
         /\ UNCHANGED <<held, pressed>>
\* code: ui/src/features/chat/follow.ts:76
\* words: A pointer or finger goes down on the conversation.
Press == pressed' = TRUE /\ UNCHANGED <<following, near, held>>
\* code: ui/src/features/chat/follow.ts:78
\* words: The pointer or finger is let go.
Release == pressed' = FALSE /\ UNCHANGED <<following, near, held>>
\* words: The user's reading, the layout and the browser all move the conversation.
Next == \/ ReadUp \/ ReadDown \/ KeyDown \/ Jump \/ Unfold \/ Settle
        \/ Grow \/ Resize \/ Drift \/ Press \/ Release
Spec == Init /\ [][Next]_vars
\* words: Follow state remains boolean.
TypeOK == following \in BOOLEAN /\ near \in BOOLEAN /\ held \in BOOLEAN /\ pressed \in BOOLEAN
\* words: While it follows, the newest message is within reach of the view's end.
AtEnd == following => near
\* words: Both hold together.
Inv == TypeOK /\ AtEnd
THEOREM InvInit == Init => Inv
BY DEF Init, Inv, TypeOK, AtEnd
\* words: Every step, the user's, the layout's or the browser's, keeps them.
THEOREM InvStep == Inv /\ [Next]_vars => Inv'
BY SMT DEF Inv, TypeOK, AtEnd, Next, vars, ReadUp, ReadDown, KeyDown, Jump, Unfold, Settle, Grow, Resize, Drift, Press, Release
\* words: In every history, a conversation that follows shows its end.
THEOREM InvHistory == Spec => []Inv
BY InvInit, InvStep, PTL DEF Spec
\* words: New content below never makes a view that is not following follow.
THEOREM GrowLeavesReader == Grow /\ ~following => ~following'
BY DEF Grow
\* words: A nudge off the end rejoins it when the box around the conversation changes size.
THEOREM NudgeRejoins == Resize /\ near /\ ~held /\ ~pressed => following' /\ near'
BY DEF Resize
\* words: A view that follows, moved by anything but the user, is back at the end.
THEOREM DriftReturns == Drift /\ following /\ ~pressed => following' /\ near'
BY DEF Drift
\* words: A settled row follows again precisely when it leaves the end within reach.
THEOREM SettleFromEnd == Settle => following' = near'
BY DEF Settle
\* words: Reading up always stops following.
THEOREM ReadUpStops == ReadUp => following' = FALSE
BY DEF ReadUp
====
