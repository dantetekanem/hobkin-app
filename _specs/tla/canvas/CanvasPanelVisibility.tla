---- MODULE CanvasPanelVisibility ----
EXTENDS CanvasPanel
VARIABLES covered, area
\* models: ui/src/features/canvas-panel/browser.ts, ui/src/features/canvas-panel/BrowserPane.tsx
\* words: A closed panel starts without a visible area.
JointInit == Init /\ covered = FALSE /\ area = FALSE
\* words: Only an open panel with an uncovered available area requests visibility.
Shown == snapshot # "closed" /\ ~covered /\ area
\* code: ui/src/features/canvas-panel/BrowserPane.tsx:85
\* words: A layout observation changes sampled coverage and area.
Layout == /\ covered' \in BOOLEAN /\ area' \in BOOLEAN /\ UNCHANGED vars
\* code: ui/src/features/canvas-panel/browser.ts:83
\* words: A completed panel state observation changes the delivered snapshot.
Panel == Next /\ UNCHANGED <<covered, area>>
JointNext == Layout \/ Panel
\* words: A closed delivered panel or covered area does not request visibility.
HiddenSafe == (snapshot = "closed" \/ covered \/ ~area) => ~Shown
\* words: Both models' safety rules hold initially.
THEOREM InitiallyJoint == JointInit => Safe /\ HiddenSafe
BY InitiallySafe DEF JointInit, HiddenSafe, Shown
\* words: Either observation preserves both rules.
THEOREM JointPreserved == Safe /\ HiddenSafe /\ JointNext => Safe' /\ HiddenSafe'
BY StepSafe DEF JointNext, Panel, Layout, Safe, HiddenSafe, Shown, vars, OwnOrigin, States, Pages
====
