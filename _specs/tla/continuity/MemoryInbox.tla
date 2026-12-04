---- MODULE MemoryInbox ----
\* models: packages/hobkin/src/cli/inbox.mjs
VARIABLES saved, heard, news
\* words: No outside memory or inbox notification exists initially.
Init == saved = FALSE /\ heard = FALSE /\ news = FALSE
\* code: packages/hobkin/src/cli/inbox.mjs:148
\* words: A successful outside save creates one unread notification.
Save == ~saved /\ saved' = TRUE /\ heard' = FALSE /\ news' = TRUE
\* code: packages/hobkin/src/cli/inbox.mjs:267
\* words: Reading the inbox does not mark it heard.
Observe == UNCHANGED <<saved,heard,news>>
\* code: packages/hobkin/src/cli/inbox.mjs:280
\* words: Acknowledgment removes the saved notification from subsequent notes.
Acknowledge == saved /\ ~heard /\ heard' = TRUE /\ news' = FALSE /\ UNCHANGED saved
Next == Save \/ Observe \/ Acknowledge
\* words: A saved item is news until acknowledged and not afterwards.
Safe == /\ (heard => saved) /\ news = (saved /\ ~heard)
THEOREM InitiallySafe == Init => Safe
BY DEF Init, Safe
THEOREM StepSafe == Safe /\ Next => Safe'
BY DEF Safe, Next, Save, Observe, Acknowledge
THEOREM NoRepeat == Acknowledge => ~news'
BY DEF Acknowledge
====
