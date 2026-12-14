---- MODULE NativeAgentKeyDelivery ----
\* models: src-tauri/src/lib.rs, src-tauri/src/composer_shortcut.rs, ui/src/app/keys.ts, ui/src/app/key-map.ts, ui/src/features/work/end-agent.ts, ui/src/app/view-store.ts
\* words: Model one non-repeating Control-X/W in the main window, from routing to a call of pressEndOf, not the confirmation or end operation itself.
EXTENDS Naturals, TLAPS
\* words: Track the visible agent, native receiver slot, key route and recipient, and calls to the End handler.
VARIABLES page, slot, key, dest, presses, lastPage, lastAgent
\* words: These fields record registration, delivery, and the target and visible page at the time of a call.
vars == <<page, slot, key, dest, presses, lastPage, lastAgent>>
\* words: Start on the first agent page without a registered receiver and before pressing the key.
Init == /\ page = 1 /\ slot = 0 /\ key = "fresh" /\ dest = 0 /\ presses = 0 /\ lastPage = 0 /\ lastAgent = 0
\* words: Zero means no agent; only two agents and one physical press are represented.
TypeOK == /\ page \in 0..2 /\ slot \in 0..2 /\ dest \in 0..2 /\ presses \in 0..2 /\ lastPage \in 0..2 /\ lastAgent \in 0..2
          /\ key \in {"fresh", "native", "dom", "done"}
\* code: ui/src/app/view-store.ts:457
\* words: The visible page changes independently of the shell receiver slot.
ChangePage == /\ page' \in 0..2 /\ page' # page /\ UNCHANGED <<slot, key, dest, presses, lastPage, lastAgent>>
\* code: src-tauri/src/lib.rs:36
\* words: Abstract registration as installing the current page's receiver, which may later become stale; IPC ordering is not modeled.
Register == /\ page # 0 /\ slot # page /\ slot' = page /\ UNCHANGED <<page, key, dest, presses, lastPage, lastAgent>>
\* code: src-tauri/src/lib.rs:462
\* words: Reload or an explicit unregister clears the native slot.
Unregister == /\ slot # 0 /\ slot' = 0 /\ UNCHANGED <<page, key, dest, presses, lastPage, lastAgent>>
\* code: src-tauri/src/composer_shortcut.rs:118
\* words: A successful native send consumes the original key and addresses the captured receiver.
RouteNative == /\ key = "fresh" /\ slot # 0 /\ key' = "native" /\ dest' = slot /\ UNCHANGED <<page, slot, presses, lastPage, lastAgent>>
\* code: src-tauri/src/composer_shortcut.rs:123
\* words: With no receiver or a failed send even with a receiver, the original key can reach the DOM handler.
RouteDom == /\ key = "fresh" /\ key' = "dom" /\ UNCHANGED <<page, slot, dest, presses, lastPage, lastAgent>>
\* code: ui/src/app/keys.ts:287
\* words: An active callback only calls the End handler for the agent it captured if that agent is still visible.
NativePress == /\ key = "native" /\ page = dest /\ presses' = presses + 1 /\ key' = "done"
               /\ lastPage' = page /\ lastAgent' = dest /\ UNCHANGED <<page, slot, dest>>
\* code: ui/src/app/keys.ts:292
\* words: Allow native delivery to be ignored even for the same agent ID, abstracting away whether its captured listener was detached.
Discard == /\ key = "native" /\ key' = "done" /\ UNCHANGED <<page, slot, dest, presses, lastPage, lastAgent>>
\* code: ui/src/app/keys.ts:228
\* words: If the DOM handler accepts the key on an agent page, it calls the End handler for that agent.
DomPress == /\ key = "dom" /\ page # 0 /\ presses' = presses + 1 /\ key' = "done"
            /\ lastPage' = page /\ lastAgent' = page /\ UNCHANGED <<page, slot, dest>>
\* code: ui/src/app/key-map.ts:168
\* words: Outside an agent page the DOM shortcut does not call the End handler.
NoAgent == /\ key = "dom" /\ page = 0 /\ key' = "done" /\ UNCHANGED <<page, slot, dest, presses, lastPage, lastAgent>>
\* words: Navigation and listener changes can interleave with routing and receiving the one key press.
Next == ChangePage \/ Register \/ Unregister \/ RouteNative \/ RouteDom \/ NativePress \/ Discard \/ DomPress \/ NoAgent
\* words: Follow the events from the initial page, or let time pass without a change.
Spec == Init /\ [][Next]_vars
\* words: One physical key cannot call the End handler twice through the native and DOM paths.
AtMostOneRequest == presses <= 1
\* words: If the handler was called, the target was the agent visible at the time of the call.
CurrentAgentOnly == presses > 0 => lastAgent = lastPage /\ lastAgent # 0
\* words: The press count is zero until routing is finished, and a captured native destination is always an agent.
DeliveryShape == /\ (key # "done" => presses = 0)
                 /\ (key = "native" => dest # 0)
\* words: Combine the safety rules with the facts needed for induction.
Inv == TypeOK /\ AtMostOneRequest /\ CurrentAgentOnly /\ DeliveryShape

LEMMA InitHolds == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, AtMostOneRequest, CurrentAgentOnly, DeliveryShape

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOneRequest, CurrentAgentOnly, DeliveryShape, vars, Next,
             ChangePage, Register, Unregister, RouteNative, RouteDom, NativePress, Discard, DomPress, NoAgent

THEOREM AlwaysSafe == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec
====
