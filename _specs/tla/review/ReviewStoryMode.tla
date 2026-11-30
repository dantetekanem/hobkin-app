---- MODULE ReviewStoryMode ----
\* models: ui/src/features/review/state/session.ts, ui/src/features/review/story/mode.ts, ui/src/features/review/story/story.ts
EXTENDS ReviewStory
VARIABLES mode, code, selection
\* words: The code panel uses the existing visible-selection model.
Panel == INSTANCE ReviewCodeSelection
\* words: The joint state tracks story, mode and panel selection.
state == <<vars, mode, code, selection>>
\* words: The initial story has a closed panel.
ModeInit == Init /\ mode = "story" /\ Panel!Init
\* code: ui/src/features/review/state/session.ts:962
\* words: Choosing Story resets to the first step and clears the code panel.
StoryStart == /\ mode' = "story" /\ step' = 0 /\ seen' = seen \cup {0}
              /\ away' = FALSE /\ code' = "closed" /\ selection' = "none"
\* code: ui/src/features/review/story/mode.ts:26
\* words: Choosing Free Roam keeps the remembered step and marks but clears the detour and panel.
RoamStart == /\ mode' = "roam" /\ UNCHANGED <<step, seen>>
             /\ away' = FALSE /\ code' = "closed" /\ selection' = "none"
\* words: In Story the projected navigation actions may occur; in Free Roam only detours are modeled here.
Walk == /\ IF mode = "story" THEN Next ELSE Detour
        /\ UNCHANGED <<mode, code, selection>>
\* words: The panel can change its visible selection independently of this projected story state.
PanelMove == Panel!Next /\ UNCHANGED <<vars, mode>>
\* words: Mode changes, story navigation and panel actions form the combined transitions.
ModeNext == StoryStart \/ RoamStart \/ Walk \/ PanelMove
\* words: Navigation retains a valid seen step and selected lines belong to the visible file.
ModeInv == Inv /\ mode \in {"story", "roam"} /\ Panel!VisibleSelection
\* words: The combined system starts in Story and follows those transitions.
ModeSpec == ModeInit /\ [][ModeNext]_state
THEOREM ModeInitial == ModeInit => ModeInv
BY StartSafe DEF ModeInit, ModeInv, Panel!Init, Panel!VisibleSelection
THEOREM ModePreserve == ModeInv /\ ModeNext => ModeInv'
BY PreserveSafe DEF ModeInv, ModeNext, StoryStart, RoamStart, Walk, PanelMove,
   Panel!Next, Panel!Navigate, Panel!Pick, Panel!Close, Panel!VisibleSelection,
   Panel!Files, Inv, Steps, Detour, vars, Panel!vars
====
