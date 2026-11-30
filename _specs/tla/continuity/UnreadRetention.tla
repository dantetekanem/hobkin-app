---- MODULE UnreadRetention ----
\* models: packages/hobkin/src/cli/unread.mjs
CONSTANT Words
VARIABLE kept

\* words: No unread words have been saved yet.
Init == kept = {}

\* code: packages/hobkin/src/cli/unread.mjs:28
\* words: Saving unread words retains existing words and deduplicates identical text.
Keep == \E words \in SUBSET Words : kept' = kept \cup words

\* code: packages/hobkin/src/cli/unread.mjs:18
\* words: Reading the saved words does not erase them.
Open == UNCHANGED kept

\* code: packages/hobkin/src/cli/unread.mjs:37
\* words: Taking the next user message clears the retained words.
Forget == kept' = {}

\* words: The file supports saving, reading and clearing.
Next == Keep \/ Open \/ Forget

\* words: Retained text belongs to the modeled collection.
TypeOK == kept \in SUBSET Words

\* words: Saving or reopening cannot lose text within the bounded collection.
Preserve == (Keep \/ Open) => kept \subseteq kept'

THEOREM InitialType == Init => TypeOK
BY DEF Init, TypeOK

THEOREM StepType == TypeOK /\ Next => TypeOK'
BY DEF TypeOK, Next, Keep, Open, Forget

THEOREM Retention == Preserve
BY DEF Preserve, Keep, Open
====
