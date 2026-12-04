---- MODULE UnreadRetention ----
\* models: packages/hobkin/src/cli/unread.mjs
CONSTANTS Words, Empty
ASSUME Empty \notin Words
VARIABLES kept, first

\* words: No unread words have been saved yet.
Init == kept = {} /\ first = Empty

\* code: packages/hobkin/src/cli/unread.mjs:28
\* words: Saving unread words retains existing words and deduplicates identical text.
Keep == \E words \in SUBSET Words :
  /\ kept' = kept \cup words
  /\ IF kept = {} /\ words # {}
        THEN first' \in words
        ELSE first' = first

\* code: packages/hobkin/src/cli/unread.mjs:18
\* words: Reading the saved words does not erase them.
Open == UNCHANGED <<kept, first>>

\* code: packages/hobkin/src/cli/unread.mjs:37
\* words: Taking the next user message clears the retained words.
Forget == kept' = {} /\ first' = Empty

\* words: The file supports saving, reading and clearing.
Next == Keep \/ Open \/ Forget

\* words: Retained text belongs to the modeled collection.
TypeOK == kept \in SUBSET Words /\
  IF kept = {} THEN first = Empty ELSE first \in kept

\* words: Saving or reopening cannot lose text within the bounded collection.
Preserve == (Keep \/ Open) => kept \subseteq kept'

\* words: Saving or reopening never changes the oldest retained text unless starting a new collection.
Oldest == (Keep \/ Open) /\ kept # {} => first' = first

THEOREM OldestPreserved == Oldest
BY DEF Oldest, Keep, Open

THEOREM InitialType == Init => TypeOK
BY DEF Init, TypeOK

THEOREM StepType == TypeOK /\ Next => TypeOK'
BY DEF TypeOK, Next, Keep, Open, Forget

THEOREM Retention == Preserve
BY DEF Preserve, Keep, Open
====
