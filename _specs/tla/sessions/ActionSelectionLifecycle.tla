---- MODULE ActionSelectionLifecycle ----
\* models: packages/hobkin/src/cli/action-dismissal.mjs, packages/hobkin/src/cli/application.mjs, packages/hobkin/src/cli/pending-read.mjs
\* words: One visible card's selection is persisted before asynchronous dispatch. A missing outcome after restart is a blocked notice, not a replay.
EXTENDS Naturals
VARIABLES receipt, active, dispatched
\* words: The receipt, in-flight flag and bounded dispatch count comprise the state.
vars == <<receipt, active, dispatched>>
\* words: The card starts visible and has not been dispatched.
Init == /\ receipt = "none" /\ active = FALSE /\ dispatched = 0
\* words: Receipt outcomes, activity and dispatch count stay within their domains.
TypeOK == /\ receipt \in {"none", "dismissed", "chosen", "completed", "unknown", "handler", "target"}
          /\ active \in BOOLEAN /\ dispatched \in 0..1
\* words: Only a card without a receipt is visible.
Visible == receipt = "none"
\* words: A settled unsuccessful or unconfirmed choice has a notice.
Notice == receipt \in {"chosen", "unknown", "handler", "target"} /\ ~active
\* words: Save the choice before dispatching it once.
\* code: packages/hobkin/src/cli/application.mjs:2107
Begin == /\ Visible /\ receipt' = "chosen" /\ active' = TRUE /\ dispatched' = 1
\* words: Dismissing a visible card records its removal without dispatch.
\* code: packages/hobkin/src/cli/pending-read.mjs:129
Dismiss == /\ Visible /\ receipt' = "dismissed" /\ UNCHANGED <<active, dispatched>>
\* words: A completed dispatch records its outcome and clears activity.
\* code: packages/hobkin/src/cli/application.mjs:2121
Finish(result) == /\ active /\ receipt' = result /\ active' = FALSE /\ UNCHANGED dispatched
\* words: A failed completion write leaves the original choice receipt and clears activity.
\* code: packages/hobkin/src/cli/application.mjs:2124
LoseFinishReceipt == /\ active /\ active' = FALSE /\ UNCHANGED <<receipt, dispatched>>
\* words: The card can be chosen, dismissed, finished or lose its completion receipt.
Next == Begin \/ Dismiss \/ LoseFinishReceipt \/ (\E result \in {"completed", "unknown", "handler", "target"}: Finish(result))
\* words: A dispatch requires a saved choice rather than a dismissal or missing receipt.
DispatchNeedsChoice == dispatched > 0 => receipt \notin {"none", "dismissed"}
\* words: An unsuccessful or unconfirmed dispatch leaves a notice instead of a visible card.
NoSilentLoss == dispatched > 0 /\ ~active /\ receipt # "completed" => Notice /\ ~Visible
\* words: The model starts from Init and permits the listed transitions or stuttering.
Spec == Init /\ [][Next]_vars
====
