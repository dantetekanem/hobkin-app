---- MODULE NewProjectChooser ----
EXTENDS Naturals, TLAPS
\* models: host/src/folder-pick.ts
VARIABLES open, waiting, starts, answer
\* words: A bounded chooser session begins idle with no request.
Init == /\ open = FALSE /\ waiting = 0 /\ starts = 0 /\ answer = "none"

\* code: host/src/folder-pick.ts:41
\* words: The first press starts one chooser and waits for its answer.
Press == /\ ~open /\ starts < 2 /\ open' = TRUE /\ waiting' = 1
         /\ starts' = starts + 1 /\ answer' = "none"

\* code: host/src/folder-pick.ts:41
\* words: A second press joins the pending answer without starting another chooser.
Join == /\ open /\ waiting = 1 /\ waiting' = 2 /\ UNCHANGED <<open, starts, answer>>

\* code: host/src/folder-pick.ts:43
\* words: A successful pick, cancellation or failure ends the shared request.
Finish == /\ open /\ open' = FALSE /\ waiting' = 0
          /\ answer' \in {"picked", "cancelled", "failed"} /\ UNCHANGED starts

\* words: At the bound the idle chooser can remain idle.
Idle == /\ ~open /\ starts = 2 /\ UNCHANGED <<open, waiting, starts, answer>>

\* words: No action creates overlapping chooser processes.
Next == Press \/ Join \/ Finish \/ Idle

\* words: A pending chooser has one or two callers and an idle chooser has none.
Safety == /\ starts \in 0..2 /\ (open => waiting \in 1..2 /\ answer = "none")
          /\ (~open => waiting = 0)

\* words: The initial chooser satisfies the waiting rule.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety

\* words: The waiting rule is preserved by each transition.
THEOREM PreserveSafety == Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Press, Join, Finish, Idle

\* words: An overlapping press never starts another chooser.
THEOREM NoDuplicate == Join => starts' = starts
BY SMT DEF Join
====
