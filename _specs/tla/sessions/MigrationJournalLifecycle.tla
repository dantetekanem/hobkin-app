---- MODULE MigrationJournalLifecycle ----
\* models: packages/hobkin/src/cli/migration/journal.mjs, packages/hobkin/src/cli/migration/cutover.mjs, packages/hobkin/src/cli/migration/admission.mjs
\* words: One migration journal with two legacy schedules. Validation can be invalidated by an edit; activation pointer publication and journal commit are distinct durable writes. Interrupted publication can be resumed through the same journal.
EXTENDS FiniteSets
CONSTANT Tasks
VARIABLES phase, validated, intents, pointer, edited
\* words: The durable journal, pointer and edit-coverage history.
vars == <<phase, validated, intents, pointer, edited>>
\* words: Start with an inventory and no validation, intents or pointer.
Init == /\ phase = "inventory" /\ validated = FALSE /\ intents = {} /\ pointer = FALSE /\ edited = FALSE
\* words: Each journal field has a valid type.
TypeOK == /\ phase \in {"inventory", "staged", "fencing", "fenced", "committed", "verified"}
          /\ validated \in BOOLEAN /\ intents \subseteq Tasks /\ pointer \in BOOLEAN /\ edited \in BOOLEAN
\* words: Finish staging the inventory.
\* code: packages/hobkin/src/cli/migration/journal.mjs:174
Stage == /\ phase = "inventory" /\ phase' = "staged"
         /\ UNCHANGED <<validated, intents, pointer, edited>>
\* words: Record successful validation of staged data.
\* code: packages/hobkin/src/cli/migration/journal.mjs:204
Validate == /\ phase = "staged" /\ ~validated /\ validated' = TRUE
            /\ UNCHANGED <<phase, intents, pointer, edited>>
\* words: An edit invalidates validation; the history flag distinguishes the revisit for coverage.
\* code: packages/hobkin/src/cli/migration/journal.mjs:189
Edit == /\ phase = "staged" /\ validated /\ validated' = FALSE /\ edited' = TRUE
        /\ UNCHANGED <<phase, intents, pointer>>
\* words: Begin fencing only after successful validation.
\* code: packages/hobkin/src/cli/migration/journal.mjs:217
BeginFence == /\ phase = "staged" /\ validated /\ phase' = "fencing"
              /\ UNCHANGED <<validated, intents, pointer, edited>>
\* words: Record an exact-task disable intent.
\* code: packages/hobkin/src/cli/migration/journal.mjs:226
Intent(t) == /\ phase = "fencing" /\ t \notin intents /\ intents' = intents \cup {t}
             /\ UNCHANGED <<phase, validated, pointer, edited>>
\* words: Record the fence receipt after every task has a matching intent.
\* code: packages/hobkin/src/cli/migration/journal.mjs:236
FenceReceipt == /\ phase = "fencing" /\ intents = Tasks /\ phase' = "fenced"
                /\ UNCHANGED <<validated, intents, pointer, edited>>
\* words: Publish the active pointer before committing the journal.
\* code: packages/hobkin/src/cli/migration/journal.mjs:254
Publish == /\ phase = "fenced" /\ ~pointer /\ pointer' = TRUE
           /\ UNCHANGED <<phase, validated, intents, edited>>
\* words: Commit the journal using the published pointer.
\* code: packages/hobkin/src/cli/migration/journal.mjs:257
Commit == /\ phase = "fenced" /\ pointer /\ phase' = "committed"
          /\ UNCHANGED <<validated, intents, pointer, edited>>
\* words: Verify the activation and mark the journal verified.
\* code: packages/hobkin/src/cli/migration/journal.mjs:268
Verify == /\ phase = "committed" /\ pointer /\ phase' = "verified"
          /\ UNCHANGED <<validated, intents, pointer, edited>>
\* words: Any permitted journal transition may occur.
Next == Stage \/ Validate \/ Edit \/ BeginFence \/ (\E t \in Tasks : Intent(t)) \/ FenceReceipt \/ Publish \/ Commit \/ Verify
\* words: Fencing and later phases require validation.
ValidatedBeforeFence == phase \in {"fencing", "fenced", "committed", "verified"} => validated
\* words: Publication requires an intent for every legacy schedule.
AllIntentsBeforePointer == pointer => intents = Tasks
\* words: In this abstraction admission requires verification and the published pointer; identity and file checks are assumed successful.
\* code: packages/hobkin/src/cli/migration/admission.mjs:47
Admitted == phase = "verified" /\ pointer
\* words: Admission cannot occur with missing validation or incomplete intents.
NoHalfPublishedAdmission == Admitted => validated /\ intents = Tasks
\* words: Start at inventory and allow journal transitions or stuttering.
Spec == Init /\ [][Next]_vars
====
