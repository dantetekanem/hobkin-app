---- MODULE AgentFocus ----
\* models: ui/src/app/AgentsDock.tsx, ui/src/features/chat/Composer.tsx, ui/src/features/hobkins/GridPages.tsx
\* words: Two agent pages above one menu screen. Focus is separate from choosing or leaving a page.
EXTENDS TLAPS
VARIABLES opener, shown, origin, before, event
vars == <<opener, shown, origin, before, event>>
Agents == {"a", "b"}
Menus == {"home", "reports"}
\* The shown place includes the agent id. origin combines previewReturn and previewFrom.
\* before and event are history for checking focus transitions, not stored UI fields.
Init == /\ opener \in Menus /\ shown = opener /\ origin = "none"
        /\ before = shown /\ event = "start"

\* code: ui/src/app/AgentsDock.tsx:236
\* words: Window return, dock focus or focus in any pane leaves the current selection and preview alone.
Restore == /\ event' = "restore" /\ before' = shown
           /\ UNCHANGED <<opener, shown, origin>>

\* code: ui/src/features/chat/Composer.tsx:327
\* words: Entering a visible composer keeps the displayed page, committing a dock preview on blur.
Field == /\ event' = "field" /\ before' = shown
         /\ origin' = "none" /\ UNCHANGED <<opener, shown>>

\* code: ui/src/app/AgentsDock.tsx:721
\* words: Down enters a preview from a menu; walking the dock keeps the first place to return to.
Walk == /\ event' = "walk" /\ before' = shown
        /\ shown' \in Agents /\ shown' # shown
        /\ origin' = IF origin = "none" THEN shown ELSE origin
        /\ UNCHANGED opener

\* code: ui/src/features/hobkins/GridPages.tsx:118
\* words: An explicit agent choice, including interacting with another pane, selects its page.
Choose == /\ event' = "choose" /\ before' = shown
          /\ shown' \in Agents /\ origin' = "none" /\ UNCHANGED opener

\* code: ui/src/app/AgentsDock.tsx:163
\* words: Escape or Up from the first row undoes a preview, or leaves an already chosen agent.
Leave == /\ shown \in Agents /\ event' = "leave" /\ before' = shown
         /\ shown' = IF origin = "none" THEN opener ELSE origin
         /\ origin' = "none" /\ UNCHANGED opener

Next == Restore \/ Field \/ Walk \/ Choose \/ Leave
Spec == Init /\ [][Next]_vars
\* words: Focus never changes the visible place. A walk can only return to its menu or another agent.
Safe == /\ opener \in Menus /\ shown \in Agents \cup {opener}
        /\ origin \in Agents \cup {opener, "none"}
        /\ (origin # "none" => shown \in Agents)
        /\ (event \in {"restore", "field"} => shown = before)

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Agents, Menus
THEOREM StepSafety == Safe /\ [Next]_vars => Safe'
BY DEF Safe, Next, Restore, Field, Walk, Choose, Leave, vars, Agents, Menus
THEOREM AlwaysSafe == Spec => []Safe
BY InitialSafety, StepSafety, PTL DEF Spec
====
