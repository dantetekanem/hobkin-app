---- MODULE ChatFollow ----
\* models: ui/src/features/chat/follow.ts, ui/src/features/chat/use-pinned-scroll.ts
\* words: Layout never takes over from a reader. Only a row opened while following can resume on settlement.
EXTENDS TLAPS
\* Record the last cause so actions that return to the same mode are distinguishable in a trace.
VARIABLES following, near, held, pressed, last
vars == <<following, near, held, pressed, last>>
Init == last = "open" /\ following = TRUE /\ near = TRUE /\ held = FALSE /\ pressed = FALSE

\* code: ui/src/features/chat/follow.ts:66
\* words: Wheel, key, drag or focus reading up cancels any pending settlement.
ReadUp == last' = "ReadUp" /\ following' = FALSE /\ held' = FALSE /\ near' \in BOOLEAN /\ UNCHANGED pressed
\* code: ui/src/features/chat/follow.ts:90
\* words: Scrolling down follows again once within reach of the end.
ReadDown == /\ last' = "ReadDown" /\ near' \in BOOLEAN /\ (following => near')
            /\ following' = (following \/ near') /\ held' = (held /\ ~near') /\ UNCHANGED pressed
\* code: ui/src/features/chat/follow.ts:71
KeyDown == last' = "KeyDown" /\ near /\ following' = TRUE /\ near' = TRUE /\ held' = FALSE /\ UNCHANGED pressed
\* code: ui/src/features/chat/follow.ts:78
Jump == last' = "Jump" /\ following' = TRUE /\ near' = TRUE /\ held' = FALSE /\ pressed' = FALSE
\* code: ui/src/features/chat/follow.ts:80
\* words: Only following can be suspended by a toggle. Toggling while reading leaves the reader in charge.
Unfold == last' = "Unfold" /\ following' = FALSE /\ held' = (following \/ held) /\ UNCHANGED <<near, pressed>>
\* code: ui/src/features/chat/follow.ts:83
\* words: A pending settlement may resume if the end remains close. A cancelled timer has no effect.
Settle == /\ last' = "Settle" /\ held /\ held' = FALSE /\ UNCHANGED pressed
          /\ near' \in BOOLEAN /\ following' = near'
\* code: ui/src/features/chat/follow.ts:85
\* words: New content, a shrinking reply or the input changing height can change proximity but never ownership.
Resize == /\ last' = "Resize" /\ near' \in BOOLEAN /\ (following => near') /\ UNCHANGED <<following, held, pressed>>
\* code: ui/src/features/chat/follow.ts:85
Grow == /\ last' = "Grow" /\ UNCHANGED <<following, held, pressed>>
        /\ IF following THEN near' = TRUE ELSE near' \in {FALSE, near}
\* code: ui/src/features/chat/follow.ts:91
\* words: Upward drift under a press is a drag, otherwise keep the current mode.
Drift == /\ last' = "Drift" /\ UNCHANGED pressed
         /\ following' = (following /\ ~pressed) /\ held' = (held /\ ~pressed)
         /\ near' \in BOOLEAN /\ (following' => near')
\* code: ui/src/features/chat/follow.ts:74
Press == last' = "Press" /\ pressed' = TRUE /\ UNCHANGED <<following, near, held>>
\* code: ui/src/features/chat/follow.ts:76
Release == last' = "Release" /\ pressed' = FALSE /\ UNCHANGED <<following, near, held>>
Next == ReadUp \/ ReadDown \/ KeyDown \/ Jump \/ Unfold \/ Settle \/ Resize \/ Grow \/ Drift \/ Press \/ Release
Spec == Init /\ [][Next]_vars
TypeOK == following \in BOOLEAN /\ near \in BOOLEAN /\ held \in BOOLEAN /\ pressed \in BOOLEAN
AtEnd == /\ (following => near /\ ~held)
         /\ (last = "ReadUp" => ~following /\ ~held)
         /\ (last \in {"KeyDown", "Jump"} => following)
Inv == TypeOK /\ AtEnd
THEOREM InvInit == Init => Inv
BY DEF Init, Inv, TypeOK, AtEnd
THEOREM InvStep == Inv /\ [Next]_vars => Inv'
BY SMT DEF Inv, TypeOK, AtEnd, Next, vars, ReadUp, ReadDown, KeyDown, Jump, Unfold, Settle, Resize, Grow, Drift, Press, Release
THEOREM InvHistory == Spec => []Inv
BY InvInit, InvStep, PTL DEF Spec
Reading == ~following /\ ~held
THEOREM ReadUpStops == ReadUp => Reading'
BY DEF ReadUp, Reading
THEOREM ReaderOwnsLayout == Reading /\ (Resize \/ Grow \/ Drift \/ Unfold \/ Settle) => Reading'
BY SMT DEF Reading, Resize, Grow, Drift, Unfold, Settle
THEOREM FollowSurvivesLayout == following /\ Resize => following' /\ near'
BY DEF Resize
====
