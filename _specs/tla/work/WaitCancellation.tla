---- MODULE WaitCancellation ----
\* models: packages/hobkin/src/cli/runtime.mjs packages/hobkin/src/cli/application.mjs host/src/agents.ts ui/src/features/work/store.ts ui/src/features/work/actions.ts
\* words: A run ID spans waits and active turns. Confirmation captures one incarnation. Cancellation checks it again in the record write.
EXTENDS TLAPS
VARIABLES state, asked, sent, effect
vars == <<state, asked, sent, effect>>
Waiting == {"wait1","wait2"}
Init == /\ state = "wait1" /\ asked = "none" /\ sent = "none" /\ effect = "none"
\* code: ui/src/features/work/actions.ts:91
Ask == /\ effect = "none" /\ sent = "none" /\ asked' = state /\ UNCHANGED <<state, sent, effect>>
\* code: packages/hobkin/src/cli/runtime.mjs:802
Wake == /\ state = "wait1" /\ effect = "none" /\ state' = "active" /\ UNCHANGED <<asked, sent, effect>>
\* code: packages/hobkin/src/cli/runtime.mjs:834
WaitAgain == /\ state = "active" /\ effect = "none" /\ state' = "wait2" /\ UNCHANGED <<asked, sent, effect>>
\* code: ui/src/features/work/store.ts:299
Confirm == /\ effect = "none" /\ asked = state /\ sent' = asked /\ UNCHANGED <<state, asked, effect>>
\* code: packages/hobkin/src/cli/runtime.mjs:902
CancelRecord == /\ state \in Waiting /\ sent = state /\ effect' = "cancelled" /\ UNCHANGED <<state, asked, sent>>
\* code: ui/src/features/work/store.ts:307
StopLive == /\ state = "active" /\ sent = state /\ effect' = "stopped" /\ UNCHANGED <<state, asked, sent>>
\* code: host/src/agents.ts:145
Stale == /\ sent # "none" /\ sent # state /\ effect = "none" /\ asked' = "none" /\ sent' = "none"
         /\ UNCHANGED <<state, effect>>
Next == Ask \/ Wake \/ WaitAgain \/ Confirm \/ CancelRecord \/ StopLive \/ Stale
Spec == Init /\ [][Next]_vars
Safe == /\ (sent # "none" => sent = asked)
        /\ (effect = "cancelled" => (state \in Waiting /\ state = asked /\ sent = state))
        /\ (effect = "stopped" => (state = "active" /\ state = asked /\ sent = state))
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Ask, Wake, WaitAgain, Confirm, CancelRecord, StopLive, Stale, Waiting, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
====
