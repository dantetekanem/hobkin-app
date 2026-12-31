---- MODULE YoloReviewQueue ----
\* models: host/src/review/reviews.ts, host/src/review/turns.ts, host/src/review/seat.ts
\* words: Background watch prioritizes YOLO candidates ahead of non-YOLO backlog within a bounded slot limit, sets retryWhenFree whenever a YOLO candidate is deferred by a full queue so YOLO never starves, and keeps non-YOLO items bounded to per-watch sweeps.
EXTENDS Naturals, TLAPS

\* words: Two YOLO candidates and one non-YOLO reviewOnFinish candidate contending for one active watch slot.
YoloIds == {1, 2}
OtherIds == {3}
AllIds == {1, 2, 3}
States == {"unwatched", "queued", "running", "done"}

\* words: Per-item preparation state, retry-when-free flag, pending watch sweep flag, and YOLO deferral witness.
VARIABLES state, retryWhenFree, watchPending, deferred
\* words: All modeled state variables.
vars == <<state, retryWhenFree, watchPending, deferred>>

\* words: Whether the bounded watch slot is currently occupied by a queued or running job.
SlotBusy == \E i \in AllIds : state[i] \in {"queued", "running"}

\* words: Every variable stays in its finite type domain.
TypeOK == /\ state \in [AllIds -> States]
          /\ retryWhenFree \in BOOLEAN
          /\ watchPending \in BOOLEAN
          /\ deferred \in BOOLEAN

\* words: Initially all three eligible items are unwatched and a watch sweep is pending.
Init == /\ state = [i \in AllIds |-> "unwatched"]
        /\ retryWhenFree = FALSE
        /\ watchPending = TRUE
        /\ deferred = FALSE

\* code: host/src/review/reviews.ts:3269
\* words: Background watch admits an eligible YOLO candidate whenever a slot is free.
AdmitYolo(i) == /\ i \in YoloIds
                /\ state[i] = "unwatched"
                /\ watchPending
                /\ ~SlotBusy
                /\ state' = [state EXCEPT ![i] = "queued"]
                /\ deferred' = FALSE
                /\ UNCHANGED <<retryWhenFree, watchPending>>

\* code: host/src/review/turns.ts:103
\* words: Background watch admits a non-YOLO backlog item only after every eligible YOLO candidate has been admitted.
AdmitOther(i) == /\ i \in OtherIds
                 /\ state[i] = "unwatched"
                 /\ watchPending
                 /\ ~SlotBusy
                 /\ \A y \in YoloIds : state[y] # "unwatched"
                 /\ state' = [state EXCEPT ![i] = "queued"]
                 /\ deferred' = FALSE
                 /\ UNCHANGED <<retryWhenFree, watchPending>>

\* code: host/src/review/reviews.ts:3659
\* words: A YOLO candidate skipped while slots are full sets retryWhenFree so the worker drains into a follow-up watch.
DeferYoloFull(i) == /\ i \in YoloIds
                    /\ state[i] = "unwatched"
                    /\ watchPending
                    /\ SlotBusy
                    /\ retryWhenFree' = TRUE
                    /\ watchPending' = FALSE
                    /\ deferred' = TRUE
                    /\ UNCHANGED state

\* code: host/src/review/reviews.ts:3661
\* words: A non-YOLO item skipped after all YOLO candidates are admitted respects watchLimit without setting retryWhenFree.
SkipOtherFull(i) == /\ i \in OtherIds
                    /\ state[i] = "unwatched"
                    /\ watchPending
                    /\ SlotBusy
                    /\ \A y \in YoloIds : state[y] # "unwatched"
                    /\ watchPending' = FALSE
                    /\ deferred' = FALSE
                    /\ UNCHANGED <<state, retryWhenFree>>

\* code: host/src/review/reviews.ts:3269
\* words: A watch sweep with no remaining unwatched items completes cleanly without scheduling another retry.
FinishWatchIdle == /\ watchPending
                   /\ \A i \in AllIds : state[i] # "unwatched"
                   /\ watchPending' = FALSE
                   /\ deferred' = FALSE
                   /\ UNCHANGED <<state, retryWhenFree>>

\* code: host/src/review/reviews.ts:3245
\* words: A subsequent external watch call arrives once the host is idle, letting remaining non-YOLO items take their next bounded turn.
NextWatch == /\ ~SlotBusy
             /\ ~watchPending
             /\ ~retryWhenFree
             /\ \E o \in OtherIds : state[o] = "unwatched"
             /\ watchPending' = TRUE
             /\ deferred' = FALSE
             /\ UNCHANGED <<state, retryWhenFree>>

\* code: host/src/review/reviews.ts:1538
\* words: The worker starts executing the queued preparation job.
StartRun(i) == /\ i \in AllIds
               /\ state[i] = "queued"
               /\ state' = [state EXCEPT ![i] = "running"]
               /\ UNCHANGED <<retryWhenFree, watchPending, deferred>>

\* code: host/src/review/reviews.ts:1546
\* words: When a job finishes with retryWhenFree set, the worker clears the flag and triggers a fresh watch sweep.
FinishRunAndRetry(i) == /\ i \in AllIds
                        /\ state[i] = "running"
                        /\ retryWhenFree
                        /\ state' = [state EXCEPT ![i] = "done"]
                        /\ retryWhenFree' = FALSE
                        /\ watchPending' = TRUE
                        /\ deferred' = FALSE

\* code: host/src/review/reviews.ts:1546
\* words: When a job finishes without retryWhenFree set, the worker returns to idle.
FinishRunDone(i) == /\ i \in AllIds
                    /\ state[i] = "running"
                    /\ ~retryWhenFree
                    /\ state' = [state EXCEPT ![i] = "done"]
                    /\ deferred' = FALSE
                    /\ UNCHANGED <<retryWhenFree, watchPending>>

\* words: Next-state relation over all background watch and worker transitions.
Next == \/ \E i \in YoloIds : AdmitYolo(i)
        \/ \E i \in OtherIds : AdmitOther(i)
        \/ \E i \in YoloIds : DeferYoloFull(i)
        \/ \E i \in OtherIds : SkipOtherFull(i)
        \/ FinishWatchIdle
        \/ NextWatch
        \/ \E i \in AllIds : StartRun(i)
        \/ \E i \in AllIds : FinishRunAndRetry(i)
        \/ \E i \in AllIds : FinishRunDone(i)

\* words: Full specification.
Spec == Init /\ [][Next]_vars

\* words: At most one item occupies the bounded active slot at any time.
AtMostOneActive == \A i, j \in AllIds :
  (state[i] \in {"queued", "running"} /\ state[j] \in {"queued", "running"}) => i = j

\* words: A non-YOLO item is never admitted while any YOLO candidate remains unwatched.
YoloBeforeOther ==
  (\E o \in OtherIds : state[o] # "unwatched") => (\A y \in YoloIds : state[y] # "unwatched")

\* words: Every YOLO deferral due to a full slot records retryWhenFree.
DeferredSetsRetry == deferred => retryWhenFree

\* words: While any YOLO candidate remains unwatched, either a watch sweep is pending or retryWhenFree will trigger one on drain.
UnwatchedYoloHasTrigger == (\E y \in YoloIds : state[y] = "unwatched") => (watchPending \/ retryWhenFree)

\* words: A retryWhenFree flag is only ever set while a slot is busy, no watch sweep is pending, and a YOLO candidate still waits.
RetryHasActiveSlot == retryWhenFree => (SlotBusy /\ ~watchPending /\ (\E y \in YoloIds : state[y] = "unwatched"))

\* words: When the queue is idle and no watch or retry is pending, every YOLO candidate has finished with zero silent starvation.
NoSilentYoloStarvation == (~SlotBusy /\ ~watchPending /\ ~retryWhenFree) => (\A y \in YoloIds : state[y] = "done")

\* words: Combined inductive safety invariant.
Inv == /\ TypeOK
       /\ AtMostOneActive
       /\ YoloBeforeOther
       /\ DeferredSetsRetry
       /\ UnwatchedYoloHasTrigger
       /\ RetryHasActiveSlot
       /\ NoSilentYoloStarvation

LEMMA InitInv == Init => Inv
  BY DEF Init, Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
         UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
         SlotBusy, YoloIds, OtherIds, AllIds, States

LEMMA StepInv == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE \E i \in YoloIds : AdmitYolo(i)
  BY <1>1 DEF Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
              UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
              AdmitYolo, SlotBusy, YoloIds, OtherIds, AllIds, States
<1>2. CASE \E i \in OtherIds : AdmitOther(i)
  BY <1>2 DEF Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
              UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
              AdmitOther, SlotBusy, YoloIds, OtherIds, AllIds, States
<1>3. CASE \E i \in YoloIds : DeferYoloFull(i)
  BY <1>3 DEF Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
              UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
              DeferYoloFull, SlotBusy, YoloIds, OtherIds, AllIds, States
<1>4. CASE \E i \in OtherIds : SkipOtherFull(i)
  BY <1>4 DEF Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
              UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
              SkipOtherFull, SlotBusy, YoloIds, OtherIds, AllIds, States
<1>5. CASE FinishWatchIdle
  BY <1>5 DEF Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
              UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
              FinishWatchIdle, SlotBusy, YoloIds, OtherIds, AllIds, States
<1>6. CASE NextWatch
  BY <1>6 DEF Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
              UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
              NextWatch, SlotBusy, YoloIds, OtherIds, AllIds, States
<1>7. CASE \E i \in AllIds : StartRun(i)
  BY <1>7 DEF Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
              UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
              StartRun, SlotBusy, YoloIds, OtherIds, AllIds, States
<1>8. CASE \E i \in AllIds : FinishRunAndRetry(i)
  BY <1>8 DEF Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
              UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
              FinishRunAndRetry, SlotBusy, YoloIds, OtherIds, AllIds, States
<1>9. CASE \E i \in AllIds : FinishRunDone(i)
  BY <1>9 DEF Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
              UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
              FinishRunDone, SlotBusy, YoloIds, OtherIds, AllIds, States
<1>10. CASE UNCHANGED vars
  BY <1>10 DEF Inv, TypeOK, AtMostOneActive, YoloBeforeOther, DeferredSetsRetry,
               UnwatchedYoloHasTrigger, RetryHasActiveSlot, NoSilentYoloStarvation,
               SlotBusy, vars
<1>11. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next

THEOREM QueueSafety == Spec => []Inv
  BY InitInv, StepInv, PTL DEF Spec
====
