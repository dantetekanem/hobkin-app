---- MODULE AudioUpload ----
\* models: host/src/audio-notes.ts
\* words: Chunked local notes are staged in order, committed with an exact count, or cleaned up without publication.
EXTENDS Naturals, TLAPS

CONSTANT Ids, MaxCheckedChunks
VARIABLES phase, count, receipt, preview, mode
vars == <<phase, count, receipt, preview, mode>>

Live == {"staged"}
Phases == Live \cup {"new", "saved", "previewed", "discarded", "failed", "expired", "cleared"}
Modes == {"open", "switching", "closing", "closed"}

TypeOK == /\ phase \in [Ids -> Phases]
          /\ count \in [Ids -> Nat]
          /\ receipt \in [Ids -> Nat]
          /\ preview \in [Ids -> BOOLEAN]
          /\ mode \in Modes

ExactReceipts == \A i \in Ids :
    IF phase[i] = "saved" THEN receipt[i] = count[i] /\ count[i] > 0
    ELSE receipt[i] = 0
ClosedClean == mode = "closed" => \A i \in Ids : phase[i] \notin Live /\ ~preview[i]
PreviewOwnsStage == \A i \in Ids : preview[i] => phase[i] = "previewed"
Inv == TypeOK /\ ExactReceipts /\ ClosedClean /\ PreviewOwnsStage

Init == /\ phase = [i \in Ids |-> "new"]
        /\ count = [i \in Ids |-> 0]
        /\ receipt = [i \in Ids |-> 0]
        /\ preview = [i \in Ids |-> FALSE]
        /\ mode = "open"

\* UUIDs are fresh per window upload. The queue serializes these operations.
\* An unobserved home switch cannot publish while a filesystem call is pending:
\* Commit below is the checked publication after successful I/O, not the rename alone.
\* code: host/src/audio-notes.ts:263
Append(i, index) == /\ mode = "open"
                    /\ phase[i] \in {"new", "staged"}
                    /\ index = count[i]
                    /\ phase' = [phase EXCEPT ![i] = "staged"]
                    /\ count' = [count EXCEPT ![i] = @ + 1]
                    /\ UNCHANGED <<receipt, preview, mode>>

\* Preview consumes its one-use upload and takes ownership of its existing path.
\* code: host/src/audio-notes.ts:382
Preview(i, requestCount) == /\ mode = "open"
                            /\ phase[i] \in Live /\ ~preview[i]
                            /\ requestCount = count[i] /\ requestCount > 0
                            /\ phase' = [phase EXCEPT ![i] = "previewed"]
                            /\ preview' = [preview EXCEPT ![i] = TRUE]
                            /\ UNCHANGED <<count, receipt, mode>>

\* code: host/src/audio-notes.ts:365
ReleasePreview(i) == /\ preview[i] /\ mode # "closed"
                     /\ preview' = [preview EXCEPT ![i] = FALSE]
                     /\ UNCHANGED <<phase, count, receipt, mode>>

\* code: host/src/audio-notes.ts:299
Commit(i, requestCount) == /\ mode = "open"
                           /\ phase[i] \in Live
                           /\ requestCount = count[i] /\ requestCount > 0
                           /\ phase' = [phase EXCEPT ![i] = "saved"]
                           /\ receipt' = [receipt EXCEPT ![i] = requestCount]
                           /\ UNCHANGED <<count, preview, mode>>

\* code: host/src/audio-notes.ts:273
Discard(i) == /\ mode = "open" /\ phase[i] \in Live
              /\ phase' = [phase EXCEPT ![i] = "discarded"]
              /\ UNCHANGED <<count, receipt, preview, mode>>

\* code: host/src/audio-notes.ts:266
Fail(i) == /\ mode = "open" /\ phase[i] \in Live
           /\ phase' = [phase EXCEPT ![i] = "failed"]
           /\ UNCHANGED <<count, receipt, preview, mode>>

\* code: host/src/audio-notes.ts:220
Expire(i) == /\ mode = "open" /\ phase[i] \in Live
             /\ phase' = [phase EXCEPT ![i] = "expired"]
             /\ UNCHANGED <<count, receipt, preview, mode>>

\* code: host/src/audio-notes.ts:149
SwitchHome == /\ mode = "open" /\ mode' = "switching"
              /\ UNCHANGED <<phase, count, receipt, preview>>

\* code: host/src/audio-notes.ts:236
CloseStore == /\ mode \in {"open", "switching"} /\ mode' = "closing"
              /\ UNCHANGED <<phase, count, receipt, preview>>

\* code: host/src/audio-notes.ts:229
ClearStages == /\ mode \in {"switching", "closing"}
               /\ mode' = IF mode = "closing" THEN "closed" ELSE "open"
               /\ phase' = [i \in Ids |-> IF phase[i] \in Live THEN "cleared" ELSE phase[i]]
               /\ preview' = [i \in Ids |-> FALSE]
               /\ UNCHANGED <<count, receipt>>

Next == \/ \E i \in Ids : Append(i, count[i])
        \/ \E i \in Ids : Preview(i, count[i])
        \/ \E i \in Ids : Commit(i, count[i])
        \/ \E i \in Ids : ReleasePreview(i)
        \/ \E i \in Ids : Discard(i)
        \/ \E i \in Ids : Fail(i)
        \/ \E i \in Ids : Expire(i)
        \/ SwitchHome
        \/ CloseStore
        \/ ClearStages

Spec == Init /\ [][Next]_vars
\* Limit the explored counts, not the inductive theorem or application.
SmallRun == \A i \in Ids : count[i] <= MaxCheckedChunks

THEOREM InitInv == Init => Inv
BY DEF Init, Inv, TypeOK, Phases, Modes, ExactReceipts, ClosedClean, PreviewOwnsStage, Live

THEOREM StepInv == Inv /\ [Next]_vars => Inv'
<1>1. ASSUME Inv, [Next]_vars PROVE Inv'
  <2>1. CASE \E i \in Ids : Append(i, count[i])
    BY SMT, <1>1, <2>1 DEF Append, Inv, TypeOK, Phases, Modes, ExactReceipts, ClosedClean, PreviewOwnsStage, Live
  <2>2. CASE \E i \in Ids : Preview(i, count[i])
    BY SMT, <1>1, <2>2 DEF Preview, Inv, TypeOK, Phases, Modes, ExactReceipts, ClosedClean, PreviewOwnsStage, Live
  <2>3. CASE \E i \in Ids : Commit(i, count[i])
    BY SMT, <1>1, <2>3 DEF Commit, Inv, TypeOK, Phases, Modes, ExactReceipts, ClosedClean, PreviewOwnsStage, Live
  <2>4. CASE \E i \in Ids : ReleasePreview(i)
    BY SMT, <1>1, <2>4 DEF ReleasePreview, Inv, TypeOK, Phases, Modes, ExactReceipts, ClosedClean, PreviewOwnsStage, Live
  <2>5. CASE \E i \in Ids : Discard(i) \/ Fail(i) \/ Expire(i)
    BY SMT, <1>1, <2>5 DEF Discard, Fail, Expire, Inv, TypeOK, Phases, Modes, ExactReceipts, ClosedClean, PreviewOwnsStage, Live
  <2>6. CASE SwitchHome \/ CloseStore
    BY SMT, <1>1, <2>6 DEF SwitchHome, CloseStore, Inv, TypeOK, Phases, Modes, ExactReceipts, ClosedClean, PreviewOwnsStage, Live
  <2>7. CASE ClearStages
    BY SMT, <1>1, <2>7 DEF ClearStages, Inv, TypeOK, Phases, Modes, ExactReceipts, ClosedClean, PreviewOwnsStage, Live
  <2>8. CASE UNCHANGED vars
    BY <1>1, <2>8 DEF vars, Inv, TypeOK, Phases, Modes, ExactReceipts, ClosedClean, PreviewOwnsStage, Live
  <2>9. QED BY <1>1, <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8 DEF Next
<1>2. QED BY <1>1

THEOREM Spec => []Inv
BY InitInv, StepInv, PTL DEF Spec
====
