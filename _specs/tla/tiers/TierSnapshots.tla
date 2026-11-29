---- MODULE TierSnapshots ----
\* models: packages/hobkin/src/cli/tiers.mjs, packages/hobkin/src/cli/application.mjs, host/src/host.ts
EXTENDS Naturals
CONSTANT Settings
VARIABLES current, draft, first, second

\* words: Two successive launches have not happened, and the editor has no draft.
Init == /\ current \in Settings
        /\ draft = "none" /\ first = "none" /\ second = "none"

\* code: host/src/host.ts:685
\* words: Editing prepares a setting without changing the committed binding.
Edit == /\ draft' \in Settings /\ UNCHANGED <<current, first, second>>

\* code: host/src/host.ts:685
\* words: Confirm commits the draft but does not change an existing launch.
Confirm == /\ draft \in Settings /\ current' = draft
           /\ draft' = "none" /\ UNCHANGED <<first, second>>

\* words: Cancel discards the draft without writing the committed setting.
Cancel == /\ draft \in Settings /\ draft' = "none"
          /\ UNCHANGED <<current, first, second>>

\* code: packages/hobkin/src/cli/application.mjs:1844
\* words: Each launch captures the current binding, not an editor draft.
Launch == /\ IF first = "none" THEN /\ first' = current /\ UNCHANGED second
             ELSE /\ second = "none" /\ second' = current /\ UNCHANGED first
          /\ UNCHANGED <<current, draft>>

\* words: The editor and two launches may interleave.
Next == Edit \/ Confirm \/ Cancel \/ Launch

\* words: Recorded bindings and drafts contain only valid settings or the absent marker.
TypeOK == /\ current \in Settings /\ draft \in Settings \cup {"none"}
          /\ first \in Settings \cup {"none"} /\ second \in Settings \cup {"none"}

THEOREM InitSafe == Init => TypeOK
BY DEF Init, TypeOK

THEOREM StepSafe == TypeOK /\ Next => TypeOK'
BY DEF TypeOK, Next, Edit, Confirm, Cancel, Launch

THEOREM Frozen == Next /\ first # "none" => first' = first
BY DEF Next, Edit, Confirm, Cancel, Launch

THEOREM CancelSafe == Cancel => current' = current
BY DEF Cancel

THEOREM Fresh == Launch /\ first # "none" => second' = current
BY DEF Launch
====
