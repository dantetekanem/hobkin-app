---- MODULE StackLifecycle ----
EXTENDS Naturals, TLAPS
\* models: host/src/review/agent-prompt.ts, host/src/host.ts
VARIABLES known, live, checking
vars == <<known, live, checking>>

\* words: One review starts with no remembered agent and no pending existence checks.
Init == /\ known = FALSE /\ live = 0 /\ checking = 0
\* code: host/src/review/agent-prompt.ts:67
\* words: An initial request reserves and completes a start; concurrent initial requests share the reservation.
First == /\ ~known /\ live < 2 /\ checking = 0
         /\ known' = TRUE /\ live' = live + 1 /\ UNCHANGED checking
\* code: host/src/review/agent-prompt.ts:66
\* words: An existing live agent can be reopened without another start.
Reuse == /\ known /\ live > 0 /\ UNCHANGED vars
\* words: An ended agent releases a live place while its remembered identity remains.
End == /\ live > 0 /\ live' = live - 1 /\ UNCHANGED <<known, checking>>
\* code: host/src/review/agent-prompt.ts:66
\* words: Two requests can both observe an ended agent before either installs a new reservation.
CheckEnded == /\ known /\ live = 0 /\ checking < 2
              /\ checking' = checking + 1 /\ UNCHANGED <<known, live>>
\* code: host/src/review/agent-prompt.ts:67
\* words: Each already-admitted existence check can complete a new start without checking the reservation again.
Complete == /\ checking > 0 /\ live < 2
            /\ checking' = checking - 1 /\ live' = live + 1 /\ known' = TRUE
\* words: Restart forgets the host's remembered agent while a durable agent can remain live.
Restart == /\ known /\ checking = 0 /\ known' = FALSE /\ UNCHANGED <<live, checking>>
Next == First \/ Reuse \/ End \/ CheckEnded \/ Complete \/ Restart
\* words: Two requests and two live agents suffice to represent the observed failure; further starts are outside the bound.
Bounded == /\ known \in BOOLEAN /\ live \in 0..2 /\ checking \in 0..2
\* words: With a retained identity and no outstanding stale checks, a live agent is reused rather than newly admitted.
THEOREM ReuseSafe == known /\ live > 0 /\ checking = 0 => ~(First \/ CheckEnded \/ Complete)
BY SMT DEF First, CheckEnded, Complete
\* words: The model's bounds hold initially and through each action.
THEOREM InitialBound == Init => Bounded
BY SMT DEF Init, Bounded
THEOREM PreserveBound == Bounded /\ Next => Bounded'
BY SMT DEF Bounded, Next, First, Reuse, End, CheckEnded, Complete, Restart, vars
====
