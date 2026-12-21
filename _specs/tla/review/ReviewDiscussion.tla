---- MODULE ReviewDiscussion ----
\* models: host/src/review/discuss.ts, ui/src/features/review/agent/agent-store.ts
\* words: One canonical review's pane is only a view of a durable conversation, not its lifetime owner.
EXTENDS TLAPS
CONSTANTS Ids, None
ASSUME NoneIsNotAnId == None \notin Ids
VARIABLES phase, id, pane, reviewing, last
vars == <<phase, id, pane, reviewing, last>>
durable == <<phase, id>>

\* Model one review whose existing conversation is readable. Permanent deletion or loss of the backing store is not modeled.
\* last is a coverage witness, not a guard, so TLC distinguishes view actions with otherwise identical successors.
Init == /\ phase = "none" /\ id = None
        /\ pane = FALSE /\ reviewing = TRUE /\ last = "init"

\* code: ui/src/features/review/agent/agent-store.ts:62
\* words: Asking for the first discussion shows the pane and starts its serialized enrollment.
Begin == /\ reviewing /\ phase = "none"
         /\ phase' = "starting" /\ pane' = TRUE /\ last' = "begin"
         /\ UNCHANGED <<id, reviewing>>

\* code: host/src/review/discuss.ts:260
\* words: A successful start keeps the new durable ID. Its reply cannot reopen a pane already hidden.
Enroll == /\ phase = "starting"
          /\ phase' = "live" /\ id' \in Ids /\ last' = "enroll"
          /\ UNCHANGED <<pane, reviewing>>

\* code: ui/src/features/review/agent/agent-store.ts:68
\* words: A refused start that created no agent leaves the view alone and can be retried.
Refuse == /\ phase = "starting"
          /\ phase' = "none" /\ last' = "refuse"
          /\ UNCHANGED <<id, pane, reviewing>>

\* code: ui/src/features/review/agent/agent-store.ts:79
\* words: Closing just the chat pane, even while starting, changes only the window.
HidePane == /\ reviewing /\ pane /\ pane' = FALSE /\ last' = "hide"
            /\ UNCHANGED <<durable, reviewing>>

\* code: ui/src/features/review/agent/AgentPane.tsx:90
\* words: Escape in the pane moves focus to the review without stopping the turn or hiding the pane.
ReturnFocus == /\ reviewing /\ pane /\ last' = "focus"
               /\ UNCHANGED <<durable, pane, reviewing>>

\* code: ui/src/features/review/agent/agent-store.ts:76
\* words: Leaving the review with Escape or its close control also hides its discussion pane.
CloseReview == /\ reviewing /\ reviewing' = FALSE /\ pane' = FALSE /\ last' = "close"
               /\ UNCHANGED durable

\* code: ui/src/features/review/agent/agent-store.ts:97
\* words: Switching to another view or review leaves the pane preference and agent intact.
SwitchAway == /\ reviewing /\ reviewing' = FALSE /\ last' = "switch"
              /\ UNCHANGED <<durable, pane>>

\* code: ui/src/features/review/agent/agent-store.ts:97
\* words: On return the pane preference again applies to the review on screen.
ReturnReview == /\ ~reviewing /\ reviewing' = TRUE /\ last' = "return"
                /\ UNCHANGED <<durable, pane>>

\* code: host/src/review/discuss.ts:203
\* words: Another Discuss opens the pane. An ask queued behind enrollment shares that agent; it cannot start a second.
ShowKnown == /\ reviewing /\ ~pane /\ phase \in {"starting", "live"}
             /\ pane' = TRUE /\ last' = "show"
             /\ UNCHANGED <<durable, reviewing>>

\* code: host/src/review/discuss.ts:278
\* words: Explicit End or terminal verdict/removal can end the agent. A finish queued during start runs after enrollment.
End == /\ phase = "live" /\ phase' = "ended" /\ last' = "end"
       /\ UNCHANGED <<id, pane, reviewing>>

\* code: host/src/review/discuss.ts:265
\* words: Discuss after End reopens the same retained conversation, even when the window forgot it.
Reopen == /\ reviewing /\ phase = "ended"
          /\ phase' = "live" /\ pane' = TRUE /\ last' = "reopen"
          /\ UNCHANGED <<id, reviewing>>

\* code: host/src/review/discuss.ts:146
\* words: Restart after enrollment discards window state but reloads the same stored agent record.
Restart == /\ phase \in {"live", "ended"}
           /\ pane' = FALSE /\ reviewing' = FALSE /\ last' = "restart"
           /\ UNCHANGED durable

ViewOnly == HidePane \/ ReturnFocus \/ CloseReview \/ SwitchAway \/ ReturnReview \/ ShowKnown \/ Restart
Next == Begin \/ Enroll \/ Refuse \/ HidePane \/ ReturnFocus \/ CloseReview \/ SwitchAway \/ ReturnReview \/ ShowKnown \/ End \/ Reopen \/ Restart
Spec == Init /\ [][Next]_vars

TypeOK == /\ phase \in {"none", "starting", "live", "ended"}
          /\ id \in Ids \union {None}
          /\ pane \in BOOLEAN /\ reviewing \in BOOLEAN
\* words: Live and ended discussions both own a durable ID; starting or refused discussions do not yet own one.
Bound == (phase \in {"live", "ended"}) <=> (id \in Ids)
Inv == TypeOK /\ Bound

\* words: Navigation cannot end or abandon the start; enrollment never reopens a closed pane; an enrolled ID never changes.
Preserves == /\ ViewOnly => UNCHANGED durable
             /\ Enroll => UNCHANGED pane
             /\ id \in Ids => id' = id
Durability == [][Preserves]_vars

LEMMA InitInv == Init => Inv
BY NoneIsNotAnId DEF Init, Inv, TypeOK, Bound

LEMMA StepInv == Inv /\ [Next]_vars => Inv'
BY DEF Inv, TypeOK, Bound, Next, vars, durable, Begin, Enroll, Refuse, HidePane, ReturnFocus, CloseReview, SwitchAway, ReturnReview, ShowKnown, End, Reopen, Restart

THEOREM AlwaysInv == Spec => []Inv
BY InitInv, StepInv, PTL DEF Spec

LEMMA StepPreserves == Inv /\ [Next]_vars => [Preserves]_vars
BY DEF Inv, Bound, Next, vars, durable, Preserves, ViewOnly, Begin, Enroll, Refuse, HidePane, ReturnFocus, CloseReview, SwitchAway, ReturnReview, ShowKnown, End, Reopen, Restart

THEOREM AlwaysDurable == Spec => Durability
BY AlwaysInv, StepPreserves, PTL DEF Spec, Durability
====
