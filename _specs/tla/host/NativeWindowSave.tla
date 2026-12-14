---- MODULE NativeWindowSave ----
\* models: src-tauri/src/lib.rs
\* words: The native window groups moves and resizes into save attempts once a generation has stayed still.
EXTENDS Naturals, TLAPS

\* Window callbacks are serialized, but the worker can run between the callback's two atomics.
\* The model bounds the number of changes, treats the quiet interval as an action guard on the
\* observed generation, and stops at the plugin call; it excludes clock timing, I/O and exit.
\* words: The maximum number of move or resize events explored in one run.
MaxChanges == 3
\* words: The model tracks the event counter, callback, debounce worker, and released write attempts.
VARIABLES generation, claiming, seen, saving, phase, pending, wrote
\* words: These fields are the entire modeled state.
vars == <<generation, claiming, seen, saving, phase, pending, wrote>>

\* words: No event, debounce worker or write attempt is outstanding at startup.
Init == /\ generation = 0 /\ claiming = FALSE /\ seen = 0 /\ saving = FALSE
        /\ phase = "idle" /\ pending = 0 /\ wrote = FALSE

\* code: src-tauri/src/lib.rs:393
\* words: A move or resize increments the generation before attempting to claim the latch.
Move == /\ generation < MaxChanges /\ ~claiming
        /\ generation' = generation + 1 /\ claiming' = TRUE
        /\ UNCHANGED <<seen, saving, phase, pending, wrote>>
\* code: src-tauri/src/lib.rs:394
\* words: If the latch is free when the callback swaps it, the callback acquires it and starts a worker.
MoveStart == /\ claiming /\ ~saving /\ claiming' = FALSE /\ saving' = TRUE /\ phase' = "sample"
             /\ UNCHANGED <<generation, seen, pending, wrote>>
\* code: src-tauri/src/lib.rs:394
\* words: A callback that finds the latch held returns without starting another debounce worker.
MoveWhileSaving == /\ claiming /\ saving /\ claiming' = FALSE
                   /\ UNCHANGED <<generation, seen, saving, phase, pending, wrote>>
\* code: src-tauri/src/lib.rs:400
\* words: The worker reads the current generation just before waiting for the next quiet interval.
Sample == /\ phase = "sample" /\ seen' = generation /\ phase' = "waiting"
          /\ UNCHANGED <<generation, claiming, saving, pending, wrote>>
\* code: src-tauri/src/lib.rs:402
\* words: If the generation changed during the interval, the worker returns to sample again.
Retry == /\ phase = "waiting" /\ seen # generation /\ phase' = "sample"
         /\ UNCHANGED <<generation, claiming, seen, saving, pending, wrote>>
\* code: src-tauri/src/lib.rs:403
\* words: If the generation matches the sample, the worker leaves the wait loop.
Stable == /\ phase = "waiting" /\ seen = generation /\ phase' = "stable"
          /\ UNCHANGED <<generation, claiming, seen, saving, pending, wrote>>
\* code: src-tauri/src/lib.rs:407
\* words: The worker releases the debounce latch before it calls the plugin, allowing a new worker to start.
Release == /\ phase = "stable" /\ phase' = "idle" /\ saving' = FALSE /\ pending' = pending + 1
           /\ UNCHANGED <<generation, claiming, seen, wrote>>
\* code: src-tauri/src/lib.rs:408
\* words: A released worker attempts a plugin write; the history bit lets TLC distinguish the first attempt from an earlier state.
Write == /\ pending > 0 /\ pending' = pending - 1 /\ wrote' = TRUE
         /\ UNCHANGED <<generation, claiming, seen, saving, phase>>

\* words: One callback or worker action may advance the state.
Next == Move \/ MoveStart \/ MoveWhileSaving \/ Sample \/ Retry \/ Stable \/ Release \/ Write
\* words: Start with no changes, then take modeled actions or leave the state unchanged.
Spec == Init /\ [][Next]_vars

\* words: Each field has the bounded type expected for this model.
TypeOK == /\ generation \in 0..MaxChanges /\ claiming \in BOOLEAN /\ seen \in 0..MaxChanges
          /\ saving \in BOOLEAN /\ phase \in {"idle", "sample", "waiting", "stable"}
          /\ pending \in 0..MaxChanges /\ wrote \in BOOLEAN
\* words: The latch is held exactly while the sole debounce worker is sampling, waiting or ready to release.
OneDebounceOwner == saving <=> phase # "idle"
\* words: A worker cannot observe a generation not yet reached.
ObservedNotFuture == seen <= generation
\* words: Each callback past its increment, latch owner and released write uses at most one of the events counted so far.
EventBudget == pending + (IF saving THEN 1 ELSE 0) + (IF claiming THEN 1 ELSE 0) <= generation
\* words: The inductive invariant joins the public rules with the event bound that preserves queue typing.
Inv == TypeOK /\ OneDebounceOwner /\ ObservedNotFuture /\ EventBudget

\* words: The model starts in a state satisfying all four invariants.
LEMMA Initial == Init => Inv
BY SMT DEF Init, Inv, TypeOK, OneDebounceOwner, ObservedNotFuture, EventBudget, MaxChanges
\* words: Every step, including stuttering, preserves all four invariants.
LEMMA Preserved == Inv /\ [Next]_vars => Inv'
BY SMT DEF Inv, TypeOK, OneDebounceOwner, ObservedNotFuture, EventBudget, MaxChanges, vars, Next,
           Move, MoveStart, MoveWhileSaving, Sample, Retry, Stable, Release, Write
\* words: All modeled executions satisfy the invariants at every step.
THEOREM Safe == Spec => []Inv
BY Initial, Preserved, PTL DEF Spec
====
