---- MODULE SystemMonitor ----
\* models: ui/src/app/SystemMonitor.tsx
\* words: One subscription per enabled live window and host epoch. A remount gets a fresh closure.
EXTENDS Naturals, TLAPS
VARIABLES stopped, subscribed, pending, probe, shown, late
vars == <<stopped, subscribed, pending, probe, shown, late>>

\* code: ui/src/app/SystemMonitor.tsx:38
Init == /\ stopped = FALSE /\ subscribed = TRUE /\ pending = 1
        /\ probe = TRUE /\ shown = FALSE /\ late = FALSE

\* code: ui/src/app/SystemMonitor.tsx:23
\* words: Only a live idle reader starts work. Skipped ticks are stuttering steps.
Tick == /\ ~stopped /\ pending = 0
        /\ pending' = pending + 1
        /\ UNCHANGED <<stopped, subscribed, probe, shown, late>>

\* code: ui/src/app/SystemMonitor.tsx:30
\* words: An older host rejected the probe. Replace the finished request with one plain read.
Fallback == /\ ~stopped /\ probe /\ pending = 1
            /\ probe' = FALSE
            /\ UNCHANGED <<stopped, subscribed, pending, shown, late>>

\* code: ui/src/app/SystemMonitor.tsx:35
\* words: Success and failure both replace the displayed reading, but not after cleanup.
Finish == /\ pending = 1 /\ pending' = 0
          /\ shown' = IF stopped THEN shown ELSE TRUE
          /\ late' = stopped
          /\ UNCHANGED <<stopped, subscribed, probe>>

\* code: ui/src/app/SystemMonitor.tsx:41
\* words: Cleanup leaves any outstanding response in flight but removes the listener and its display.
Stop == /\ stopped' = TRUE /\ subscribed' = FALSE /\ shown' = FALSE
        /\ UNCHANGED <<pending, probe, late>>

Next == Tick \/ Fallback \/ Finish \/ Stop
Spec == Init /\ [][Next]_vars

Inv == /\ stopped \in BOOLEAN /\ subscribed \in BOOLEAN /\ pending \in 0..1
       /\ probe \in BOOLEAN /\ shown \in BOOLEAN /\ late \in BOOLEAN
       /\ subscribed = ~stopped
       /\ (stopped => ~shown)
       /\ (late => stopped /\ pending = 0)

THEOREM Initial == Init => Inv
BY SMT DEF Init, Inv

THEOREM Step == Inv /\ [Next]_vars => Inv'
<1>1. Inv /\ Tick => Inv' BY SMT DEF Inv, Tick
<1>2. Inv /\ Fallback => Inv' BY SMT DEF Inv, Fallback
<1>3. Inv /\ Finish => Inv' BY SMT DEF Inv, Finish
<1>4. Inv /\ Stop => Inv' BY SMT DEF Inv, Stop
<1>5. Inv /\ UNCHANGED vars => Inv' BY SMT DEF Inv, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next

THEOREM Safe == Spec => []Inv
BY Initial, Step, PTL DEF Spec
====
