---- MODULE WindowActivityTail ----
\* models: host/src/windows.ts, host/src/host.ts, host/src/state-sync.ts
\* words: One tails-capable window and one job, with an atomic publish or watch pass and successful sends.
EXTENDS Naturals, TLAPS

\* A generation counts visible feed changes; zero means absent. Changes that leave the tail identical,
\* wire diffs, and scheduling across windows or jobs are outside this model. Cool abstracts time, not timer delivery.
\* history records coverage only: an action can reach a distinct state even if it restores an earlier view.
\* words: The host's feed, the window's last sent view, and the pending tail bookkeeping.
VARIABLES source, held, watched, mode, recent, due, opened, history

\* words: All fields that can change during the sender lifecycle.
vars == <<source, held, watched, mode, recent, due, opened, history>>

\* words: A newly open window starts with no job in this model.
Init == /\ source = 0 /\ held = 0 /\ watched = FALSE /\ mode = "none"
        /\ recent = FALSE /\ due = FALSE /\ opened = TRUE /\ history = {}

\* words: Each sender field has one of the bounded values represented here.
TypeOK == /\ source \in 0..3 /\ held \in 0..3 /\ watched \in BOOLEAN /\ mode \in {"none", "tail", "whole"}
          /\ recent \in BOOLEAN /\ due \in BOOLEAN /\ opened \in BOOLEAN
          /\ history \subseteq {"deferred", "sent", "forgot", "watch", "remove", "flush"}

\* code: host/src/windows.ts:81
\* words: A new job, watched job or cooled tail can be sent immediately.
Immediate == /\ opened /\ source < 3 /\ (watched \/ held = 0 \/ ~recent)
             /\ source' = source + 1 /\ held' = source' /\ mode' = (IF watched THEN "whole" ELSE "tail")
             /\ recent' = ~watched /\ due' = FALSE /\ history' = history \cup {"sent"}
             /\ UNCHANGED <<watched, opened>>

\* code: host/src/windows.ts:93
\* words: A recently sent tail changes again before its next allowed send.
Defer == /\ opened /\ source > 0 /\ source < 3 /\ ~watched /\ recent
         /\ source' = source + 1 /\ due' = TRUE /\ history' = history \cup {"deferred"}
         /\ UNCHANGED <<held, watched, mode, recent, opened>>

\* code: host/src/windows.ts:187
\* words: Toggling watch sends the current full view or tail without waiting for the cooldown.
Watch == /\ opened /\ watched' = ~watched /\ held' = source
         /\ mode' = (IF source = 0 THEN "none" ELSE IF watched THEN "tail" ELSE "whole")
         /\ recent' = (source # 0 /\ watched) /\ due' = FALSE /\ history' = history \cup {"watch"}
         /\ UNCHANGED <<source, opened>>

\* code: host/src/windows.ts:92
\* words: Time reaches the earliest next send for the open window's tail.
Cool == /\ opened /\ recent /\ recent' = FALSE
        /\ UNCHANGED <<source, held, watched, mode, due, opened, history>>

\* code: host/src/windows.ts:198
\* words: Send the newest deferred tail after its cooldown.
Flush == /\ opened /\ due /\ ~recent /\ held' = source /\ recent' = TRUE /\ due' = FALSE
         /\ history' = history \cup {"flush"} /\ UNCHANGED <<source, watched, mode, opened>>

\* code: host/src/windows.ts:102
\* words: Forget a disappeared job and any outstanding tail for it.
Remove == /\ opened /\ source # 0 /\ source' = 0 /\ held' = 0 /\ mode' = "none" /\ due' = FALSE /\ recent' = FALSE
          /\ history' = history \cup {"remove"} /\ UNCHANGED <<opened, watched>>

\* code: host/src/windows.ts:177
\* words: A host reset rebuilds the current view without waiting for any previous send.
Reset == /\ opened /\ held' = source /\ mode' = (IF source = 0 THEN "none" ELSE IF watched THEN "whole" ELSE "tail")
         /\ recent' = (source # 0 /\ ~watched) /\ due' = FALSE /\ history' = history \cup {"forgot"}
         /\ UNCHANGED <<source, watched, opened>>

\* code: host/src/windows.ts:160
\* words: The socket closes and this window receives no more sends.
Close == /\ opened /\ opened' = FALSE /\ UNCHANGED <<source, held, watched, mode, recent, due, history>>

\* words: One event from the sender lifecycle may advance the state.
Next == Immediate \/ Defer \/ Watch \/ Cool \/ Flush \/ Remove \/ Reset \/ Close

\* words: Start with the initial view and take only modeled events or leave the state unchanged.
Spec == Init /\ [][Next]_vars

\* words: A window watching the job holds its current feed generation without a deferred tail.
WholeViewCurrent == opened /\ watched => held = source /\ ~due

\* words: If an open window trails the source, the unwatched tail is marked due.
UnsentTailOwed == opened /\ held # source => due /\ ~watched

\* words: The types and both delivery rules form the inductive safety predicate.
Safety == TypeOK /\ WholeViewCurrent /\ UnsentTailOwed

\* words: The initial empty view satisfies the safety predicate.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, TypeOK, WholeViewCurrent, UnsentTailOwed

\* words: Every event, including a step that leaves the view alone, preserves safety.
THEOREM StepSafety == Safety /\ [Next]_vars => Safety'
BY SMT DEF Safety, TypeOK, WholeViewCurrent, UnsentTailOwed, Next, vars,
           Immediate, Defer, Watch, Cool, Flush, Remove, Reset, Close

\* words: All modeled behaviors preserve safety for the lifetime of the window.
THEOREM AlwaysSafe == Spec => []Safety
BY PTL, InitialSafety, StepSafety DEF Spec
====
