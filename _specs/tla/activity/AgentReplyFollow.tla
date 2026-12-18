---- MODULE AgentReplyFollow ----
\* models: ui/src/features/agent-activity/follow.ts
\* words: Which part of the newest agent reply the transcript shows after layout or a reader's scroll.
EXTENDS TLAPS
\* last records the cause of the current position so the reader's choices can be checked separately.
VARIABLES following, keepOpening, overflow, target, last
vars == <<following, keepOpening, overflow, target, last>>

\* words: History opens at the end or at the reader's saved position, without claiming a new reply.
Init == /\ last = "open"
        /\ following \in BOOLEAN /\ keepOpening = FALSE /\ overflow \in BOOLEAN
        /\ target = IF following THEN "end" ELSE "reader"

\* overflow means the bottom would put the first line above the top fade. A live row replaced
\* by its saved answer is the same reply. An unrelated row ends protection of the old reply.
Kinds == {"new", "same", "other"}
\* code: ui/src/features/agent-activity/follow.ts:118
Layout(kind) ==
    /\ last' = kind
    /\ overflow' \in BOOLEAN
    /\ keepOpening' = CASE kind = "new" -> following
                        [] kind = "same" -> keepOpening
                        [] OTHER -> FALSE
    /\ following' = IF keepOpening' THEN ~overflow' ELSE following
    /\ target' = IF following' THEN "end" ELSE IF keepOpening' THEN "opening" ELSE "reader"

\* code: ui/src/features/agent-activity/follow.ts:216
\* words: Reading elsewhere takes control from the automatic scroll.
Read == /\ last' = "read"
        /\ following' = FALSE /\ keepOpening' = FALSE /\ target' = "reader"
        /\ UNCHANGED overflow
\* code: ui/src/features/agent-activity/follow.ts:228
\* words: The newest button or returning to the end follows the rest of this message.
Newest == /\ last' = "newest"
          /\ following' = TRUE /\ keepOpening' = FALSE /\ target' = "end"
          /\ UNCHANGED overflow
Next == (\E k \in Kinds : Layout(k)) \/ Read \/ Newest
Spec == Init /\ [][Next]_vars

TypeOK == /\ last \in {"open", "new", "same", "other", "read", "newest"}
          /\ following \in BOOLEAN /\ keepOpening \in BOOLEAN /\ overflow \in BOOLEAN
          /\ target \in {"end", "opening", "reader"}
\* words: Automatic following never hides the opening of a protected reply. Manual reading owns its position.
Position == /\ (last = "read" => target = "reader")
            /\ (last = "newest" => target = "end" /\ ~keepOpening)
            /\ (following <=> target = "end")
            /\ (keepOpening /\ overflow <=> target = "opening")
            /\ (~following /\ ~keepOpening <=> target = "reader")
Inv == TypeOK /\ Position
THEOREM Base == Init => Inv
BY SMT DEF Init, Inv, TypeOK, Position
THEOREM Step == Inv /\ [Next]_vars => Inv'
BY SMT DEF Inv, TypeOK, Position, Next, vars, Kinds, Layout, Read, Newest
THEOREM History == Spec => []Inv
BY Base, Step, PTL DEF Spec
THEOREM LongArrival == following /\ Layout("new") /\ overflow' => target' = "opening"
BY SMT DEF Layout
THEOREM CompletionKeepsChoice == Layout("same") => keepOpening' = keepOpening
BY SMT DEF Layout
THEOREM ReadingStaysPut == Inv /\ target = "reader" /\ (\E k \in Kinds : Layout(k)) => target' = "reader"
BY SMT DEF Inv, TypeOK, Position, Kinds, Layout
====
