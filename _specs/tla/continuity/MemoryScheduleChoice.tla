---- MODULE MemoryScheduleChoice ----
\* models: packages/hobkin/src/cli/harnesses.mjs, packages/hobkin/src/cli/pi-extensions.mjs
VARIABLES shared, legacy, own, scheduled, oldScheduler
\* words: Reuse ordinary memory selection.
Memory == INSTANCE MemoryExtensionChoice
\* words: Both installed extensions are selected before shared resources are supplied.
Init == Memory!Init /\ scheduled = FALSE /\ oldScheduler = TRUE
\* code: packages/hobkin/src/cli/harnesses.mjs:226
\* words: Select memory and schedule resources independently while retaining the other extension.
Select == Memory!Select /\ \E s \in BOOLEAN : scheduled' = s /\ oldScheduler' = ~s
\* words: Neither duplicate resource is selected and the other extension remains.
Joint == Memory!Safe /\ oldScheduler = ~scheduled
THEOREM InitiallyJoint == Init => Joint
BY DEF Init, Joint, Memory!Init, Memory!Safe
THEOREM SelectJoint == Select => Joint'
BY DEF Select, Joint, Memory!Select, Memory!Safe
====
