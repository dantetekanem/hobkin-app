---- MODULE NewProjectDirections ----
EXTENDS TLAPS
\* models: packages/hobkin/src/cli/work/store.mjs
VARIABLES text, supplied

\* words: No description has been stored in the new project.
Init == text = "none" /\ supplied = "none"

\* code: packages/hobkin/src/cli/work/store.mjs:738
\* words: A nonblank description is stored as the supplied normalized text.
Write == /\ supplied' \in {"a", "b"} /\ text' = supplied'

\* code: packages/hobkin/src/cli/work/store.mjs:740
\* words: A blank input leaves the existing description unchanged.
Blank == /\ supplied' = "none" /\ UNCHANGED text

\* words: The model considers only local text storage, not downstream use.
Next == Write \/ Blank

\* words: A nonblank supplied value is reflected in storage.
Safety == supplied # "none" => text = supplied

\* words: The empty description is valid.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety

\* words: Either storage operation preserves the invariant.
THEOREM PreserveSafety == Next => Safety'
BY SMT DEF Next, Write, Blank, Safety

\* words: Blank input never erases a description.
THEOREM BlankPreserves == Blank => text' = text
BY SMT DEF Blank
====
