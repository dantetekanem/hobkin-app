---- MODULE MemoryUnread ----
\* models: packages/hobkin/src/cli/prompt-parts.mjs, packages/hobkin/src/cli/unread.mjs, packages/hobkin/src/cli/application.mjs
CONSTANT Versions, Words, Empty
VARIABLES current, written, told, pending, kept, first
\* words: Reuse memory note acknowledgment and unread text retention, with the oldest retained text it keeps.
News == INSTANCE MemoryNews
Unread == INSTANCE UnreadRetention
Init == News!Init /\ Unread!Init
\* words: Edit or offer a note without altering retained user text.
Edit == News!Edit /\ UNCHANGED <<kept, first>>
Offer == News!Offer /\ UNCHANGED <<kept, first>>
\* code: packages/hobkin/src/cli/application.mjs:1198
\* words: A taken-back message does not acknowledge its note.
TakeBack == News!Reject /\ UNCHANGED <<kept, first>>
\* code: packages/hobkin/src/cli/runtime.mjs:1346
\* words: Closing on an unread message retains its words without acknowledging its note.
CloseUnread == News!Reject /\ Unread!Keep
\* code: packages/hobkin/src/cli/application.mjs:1201
\* words: A read message acknowledges its carried snapshot only.
Read == News!Accept /\ UNCHANGED <<kept, first>>
\* words: Opening the retained input changes neither the note nor text.
Open == Unread!Open /\ UNCHANGED <<current,written,told,pending>>
\* words: A new submitted message clears retained input independently of note acknowledgment.
Submit == Unread!Forget /\ UNCHANGED <<current,written,told,pending>>
Next == Edit \/ Offer \/ TakeBack \/ CloseUnread \/ Read \/ Open \/ Submit
\* words: The two stores retain their modeled types throughout interaction.
Joint == News!TypeOK /\ Unread!TypeOK
THEOREM InitiallyJoint == Init => Joint
BY DEF Init, Joint, News!Init, News!TypeOK, Unread!Init, Unread!TypeOK
THEOREM StepJoint == Joint /\ Next => Joint'
BY DEF Joint, Next, Edit, Offer, TakeBack, CloseUnread, Read, Open, Submit,
       News!TypeOK, News!Edit, News!Offer, News!Reject, News!Accept,
       Unread!TypeOK, Unread!Keep, Unread!Open, Unread!Forget
THEOREM NoLossOnClose == CloseUnread => (kept \subseteq kept' /\ told' = told)
BY DEF CloseUnread, News!Reject, Unread!Keep
THEOREM NoAckOnReturn == TakeBack => told' = told
BY DEF TakeBack, News!Reject
====
