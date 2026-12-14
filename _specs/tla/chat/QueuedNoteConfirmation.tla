---- MODULE QueuedNoteConfirmation ----
\* models: ui/src/lib/host/connection.ts, ui/src/features/hobkins/HobkinScreen.tsx, ui/src/features/hobkins/sent-notes.ts, packages/hobkin/src/cli/runner.mjs
\* words: One queued submission with a fresh note ID. A confirmation check only reads that ID. Other messages, turn consumption, and runtime restarts are out of scope.
EXTENDS Naturals, TLAPS
VARIABLES phase, copies
vars == <<phase, copies>>

Phases == {"draft", "sending", "lost", "checking", "miss", "confirmed", "dismissed", "answered"}
TypeOK == /\ phase \in Phases /\ copies \in Nat
AtMostOne == copies \in {0, 1}
ConfirmationMeansSaved == phase = "confirmed" => copies = 1
DraftHasNotQueued == phase = "draft" => copies = 0
Inv == TypeOK /\ AtMostOne /\ ConfirmationMeansSaved /\ DraftHasNotQueued

Init == /\ phase = "draft" /\ copies = 0

\* code: ui/src/features/hobkins/HobkinScreen.tsx:989
Send == /\ phase = "draft" /\ phase' = "sending" /\ UNCHANGED copies
\* code: packages/hobkin/src/cli/runner.mjs:865
Keep == /\ phase \in {"sending", "lost", "checking", "miss", "dismissed"}
        /\ copies = 0 /\ copies' = 1 /\ UNCHANGED phase
\* code: ui/src/features/hobkins/HobkinScreen.tsx:1003
Answer == /\ phase = "sending" /\ phase' = "answered" /\ UNCHANGED copies
\* code: ui/src/features/hobkins/HobkinScreen.tsx:1007
Lose == /\ phase = "sending" /\ phase' = "lost" /\ UNCHANGED copies
\* code: ui/src/features/hobkins/HobkinScreen.tsx:928
Check == /\ phase \in {"lost", "miss"} /\ phase' = "checking" /\ UNCHANGED copies
\* code: ui/src/features/hobkins/HobkinScreen.tsx:936
Miss == /\ phase = "checking" /\ phase' = "miss" /\ UNCHANGED copies
\* code: ui/src/features/hobkins/HobkinScreen.tsx:939
Confirm == /\ phase = "checking" /\ copies = 1 /\ phase' = "confirmed" /\ UNCHANGED copies
\* code: ui/src/features/hobkins/HobkinScreen.tsx:1037
Dismiss == /\ phase \in {"lost", "miss"} /\ phase' = "dismissed" /\ UNCHANGED copies

Next == Send \/ Keep \/ Answer \/ Lose \/ Check \/ Miss \/ Confirm \/ Dismiss
Spec == Init /\ [][Next]_vars

THEOREM Safety == Spec => []Inv
<1>1. Init => Inv
  BY DEF Init, Inv, TypeOK, Phases, AtMostOne, ConfirmationMeansSaved, DraftHasNotQueued
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Send => Inv' BY DEF Send, Inv, TypeOK, Phases, AtMostOne, ConfirmationMeansSaved, DraftHasNotQueued
  <2>2. Inv /\ Keep => Inv' BY DEF Keep, Inv, TypeOK, Phases, AtMostOne, ConfirmationMeansSaved, DraftHasNotQueued
  <2>3. Inv /\ Answer => Inv' BY DEF Answer, Inv, TypeOK, Phases, AtMostOne, ConfirmationMeansSaved, DraftHasNotQueued
  <2>4. Inv /\ Lose => Inv' BY DEF Lose, Inv, TypeOK, Phases, AtMostOne, ConfirmationMeansSaved, DraftHasNotQueued
  <2>5. Inv /\ Check => Inv' BY DEF Check, Inv, TypeOK, Phases, AtMostOne, ConfirmationMeansSaved, DraftHasNotQueued
  <2>6. Inv /\ Miss => Inv' BY DEF Miss, Inv, TypeOK, Phases, AtMostOne, ConfirmationMeansSaved, DraftHasNotQueued
  <2>7. Inv /\ Confirm => Inv' BY DEF Confirm, Inv, TypeOK, Phases, AtMostOne, ConfirmationMeansSaved, DraftHasNotQueued
  <2>8. Inv /\ Dismiss => Inv' BY DEF Dismiss, Inv, TypeOK, Phases, AtMostOne, ConfirmationMeansSaved, DraftHasNotQueued
  <2>9. Inv /\ (UNCHANGED vars) => Inv' BY DEF vars, Inv, TypeOK, AtMostOne, ConfirmationMeansSaved, DraftHasNotQueued
  <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9 DEF Next
<1> QED BY PTL, <1>1, <1>2 DEF Spec
====
