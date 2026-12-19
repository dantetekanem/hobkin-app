---- MODULE AgentReplyFollow ----
\* models: ui/src/features/agent-activity/follow.ts
\* words: Incoming agent replies leave manual reading alone, even near the bottom or during a row toggle.
EXTENDS TLAPS
\* The target describes who controls scrolling, not the browser's pixel position.
\* last and wasFollowing record the cause and previous mode to check each decision.
VARIABLES following, held, target, last, wasFollowing
vars == <<following, held, target, last, wasFollowing>>
Init == /\ last = "open" /\ held = FALSE
        /\ following \in BOOLEAN /\ wasFollowing = following
        /\ target = IF following THEN "end" ELSE "reader"

\* code: ui/src/features/agent-activity/follow.ts:143
\* words: All layout changes, including growth and saved answers, use the same follow decision.
Layout == /\ last' = "layout" /\ wasFollowing' = following
          /\ UNCHANGED <<following, held>>
          /\ target' = IF following THEN "end" ELSE "reader"
\* code: ui/src/features/agent-activity/follow.ts:108
\* words: A wheel, key, reading command or upward drag (even detected during layout) cancels settlement.
Read == /\ last' = "read" /\ wasFollowing' = following
        /\ following' = FALSE /\ held' = FALSE /\ target' = "reader"
\* code: ui/src/features/agent-activity/follow.ts:126
Toggle == /\ last' = "toggle" /\ wasFollowing' = following
          /\ held' = (following \/ held) /\ following' = FALSE /\ target' = "reader"
\* code: ui/src/features/agent-activity/follow.ts:131
Settle == /\ held /\ last' = "settle" /\ wasFollowing' = following
          /\ held' = FALSE /\ following' \in BOOLEAN
          /\ target' = IF following' THEN "end" ELSE "reader"
\* code: ui/src/features/agent-activity/follow.ts:189
\* words: Newest or returning to the bottom resumes following and cancels any hold.
Newest == /\ last' = "newest" /\ wasFollowing' = following
          /\ following' = TRUE /\ held' = FALSE /\ target' = "end"
Next == Layout \/ Read \/ Toggle \/ Settle \/ Newest
Spec == Init /\ [][Next]_vars

TypeOK == /\ last \in {"open", "layout", "read", "toggle", "settle", "newest"}
          /\ following \in BOOLEAN /\ wasFollowing \in BOOLEAN /\ held \in BOOLEAN
          /\ target \in {"end", "reader"}
Reading == ~following /\ ~held
Position == /\ (following <=> target = "end") /\ (held => ~following)
            /\ (last = "layout" => following = wasFollowing)
            /\ (last = "read" => Reading)
            /\ (last = "newest" => target = "end")
Inv == TypeOK /\ Position
THEOREM Base == Init => Inv
BY SMT DEF Init, Inv, TypeOK, Position, Reading
THEOREM Step == Inv /\ [Next]_vars => Inv'
BY SMT DEF Inv, TypeOK, Position, Reading, Next, vars, Layout, Read, Toggle, Settle, Newest
THEOREM History == Spec => []Inv
BY Base, Step, PTL DEF Spec
THEOREM ReaderOwnsLayout == Reading /\ (Layout \/ Toggle \/ Settle) => Reading' /\ target' = "reader"
BY SMT DEF Reading, Layout, Toggle, Settle
====
