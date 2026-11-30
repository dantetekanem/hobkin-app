---- MODULE ReviewStoryFlow ----
\* models: ui/src/features/review/state/session.ts, ui/src/features/review/story/story.ts
EXTENDS ReviewStory
VARIABLE flow
\* words: The graph can be read horizontally or vertically.
Flows == {"horizontal", "vertical"}
\* words: The joint state contains navigation and orientation.
jointVars == <<step, seen, away, flow>>
\* words: The story starts normally with horizontal orientation.
JointInit == Init /\ flow = "horizontal"
\* code: ui/src/features/review/state/session.ts:971
\* words: Changing orientation leaves the remembered step and seen marks alone in a fixed story.
Turn == /\ flow' \in Flows \ {flow} /\ UNCHANGED vars
\* words: Navigation leaves graph orientation unchanged.
Navigate == Next /\ UNCHANGED flow
\* words: Either the graph turns or the reviewer navigates.
JointNext == Turn \/ Navigate
\* words: The remembered step is valid and seen regardless of orientation.
JointInv == Inv /\ flow \in Flows
\* words: The combined model follows the two kinds of transition.
JointSpec == JointInit /\ [][JointNext]_jointVars
THEOREM JointStart == JointInit => JointInv
BY StartSafe DEF JointInit, JointInv, Flows
THEOREM JointPreserve == JointInv /\ JointNext => JointInv'
BY PreserveSafe DEF JointInv, JointNext, Turn, Navigate, Flows, vars, Inv, Steps
====
