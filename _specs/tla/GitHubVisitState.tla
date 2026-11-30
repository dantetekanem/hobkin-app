---- MODULE GitHubVisitState ----
EXTENDS TLAPS
\* models: ui/src/app/location.ts, integrations/github/window/GitHubScreen.tsx
VARIABLES visiting, shown, saved
Choices == [tab: {"pulls", "issues"}, project: {"all", "api"}, order: {"newest", "oldest"}]
Default == [tab |-> "pulls", project |-> "all", order |-> "newest"]

\* words: A new visit starts with the default tab, all projects, and newest order.
Init == /\ visiting = TRUE /\ shown = Default /\ saved = Default

\* code: ui/src/app/location.ts:185
\* words: Choosing controls saves the current visit's values.
Choose == /\ visiting /\ shown' \in Choices /\ saved' = shown' /\ UNCHANGED visiting

\* code: ui/src/app/location.ts:194
\* words: Leaving the page retains its visit values for history.
Leave == /\ visiting /\ visiting' = FALSE /\ UNCHANGED <<shown, saved>>

\* code: ui/src/app/location.ts:257
\* words: History or reload restores the saved visit without resetting its controls.
Restore == /\ visiting' = TRUE /\ shown' = saved /\ UNCHANGED saved

\* code: ui/src/app/location.ts:297
\* words: A deliberate new visit discards the earlier controls.
Fresh == /\ visiting' = TRUE /\ shown' = Default /\ saved' = Default

Next == Choose \/ Leave \/ Restore \/ Fresh

\* words: The visible visit agrees with its saved controls whenever the page is active.
Inv == /\ visiting \in BOOLEAN /\ shown \in Choices /\ saved \in Choices
       /\ (visiting => shown = saved)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Choices, Default

THEOREM Preservation == Inv /\ Next => Inv'
<1>1. Inv /\ Choose => Inv' BY SMT DEF Inv, Choose
<1>2. Inv /\ Leave => Inv' BY SMT DEF Inv, Leave
<1>3. Inv /\ Restore => Inv' BY SMT DEF Inv, Restore
<1>4. Inv /\ Fresh => Inv' BY SMT DEF Inv, Fresh, Choices, Default
<1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Next

THEOREM RestoredChoice == Restore => shown' = saved
BY SMT DEF Restore
====
