---- MODULE DeskPostingReceipt ----
\* models: packages/hobkin/src/cli/desk-queue.mjs, packages/hobkin/src/cli/application.mjs
\* words: One ordinary breakpoint notice stays in durable posting until the Chat view containing it is saved and acknowledgement succeeds.
EXTENDS TLAPS

\* The bound excludes digests, report actions, queue repair, and concurrent writers.
\* A failed Chat save does not advance the model; the application stops before acknowledgement.
VARIABLES state, routed, saved, history

\* words: Track the durable queue stage, the volatile receipt, saved Chat, and coverage of interruptions.
vars == <<state, routed, saved, history>>

\* words: The desk has not yet held, routed, or saved this notice.
Init == /\ state = "new" /\ routed = FALSE /\ saved = FALSE /\ history = {}

\* code: packages/hobkin/src/cli/desk-queue.mjs:439
\* words: Hold the incoming breakpoint notice instead of posting it now.
Hold == /\ state = "new" /\ state' = "held" /\ UNCHANGED <<routed, saved, history>>

\* code: packages/hobkin/src/cli/desk-queue.mjs:349
\* words: Move a releasable held notice into the durable posting queue.
Release == /\ state = "held" /\ state' = "posting" /\ UNCHANGED <<routed, saved, history>>

\* code: packages/hobkin/src/cli/desk-queue.mjs:440
\* words: Remember the durable posting ID for this refresh's acknowledgement.
Route == /\ state = "posting" /\ ~routed /\ routed' = TRUE /\ UNCHANGED <<state, saved, history>>

\* code: packages/hobkin/src/cli/application.mjs:1098
\* words: Save the refreshed view containing the routed notice before acknowledging it.
SaveChat == /\ routed /\ ~saved /\ saved' = TRUE /\ UNCHANGED <<state, routed, history>>

\* code: packages/hobkin/src/cli/desk-queue.mjs:461
\* words: If acknowledgement fails, the receipt is already cleared but the durable posting can be retried.
AckFails == /\ routed /\ saved /\ routed' = FALSE /\ history' = history \cup {"fail"} /\ UNCHANGED <<state, saved>>

\* code: packages/hobkin/src/cli/desk-queue.mjs:460
\* words: Remove the posted notice from the durable queue after the view is saved.
Ack == /\ state = "posting" /\ routed /\ saved /\ state' = "gone" /\ routed' = FALSE /\ UNCHANGED <<saved, history>>

\* code: packages/hobkin/src/cli/desk-queue.mjs:309
\* words: Reopening the desk clears its volatile posting receipt without removing the durable record.
Restart == /\ routed /\ routed' = FALSE /\ history' = history \cup {"restart"} /\ UNCHANGED <<state, saved>>

\* words: Hold or release the notice, route it to Chat, acknowledge it, or reopen the desk.
Next == Hold \/ Release \/ Route \/ SaveChat \/ AckFails \/ Ack \/ Restart

\* words: Start with a new notice and allow these desk operations or no change.
Spec == Init /\ [][Next]_vars

\* words: A notice removed from the posting queue has reached saved Chat.
NotLost == state = "gone" => saved

\* words: A live route receipt refers to a notice still in durable posting.
RetryDurable == routed => state = "posting"

\* words: Both safety rules must hold together at each step.
Safety == NotLost /\ RetryDurable

\* words: An empty desk satisfies both safety rules.
THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety, NotLost, RetryDurable

\* words: Each desk operation preserves the rules, including interruption and no change.
THEOREM StepSafety == Safety /\ [Next]_vars => Safety'
BY DEF Safety, NotLost, RetryDurable, Next, vars,
       Hold, Release, Route, SaveChat, AckFails, Ack, Restart

\* words: Neither rule can break along any behavior of this model.
THEOREM AlwaysSafe == Spec => []Safety
BY PTL, InitialSafety, StepSafety DEF Spec
====
