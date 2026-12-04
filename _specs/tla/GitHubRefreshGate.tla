---- MODULE GitHubRefreshGate ----
EXTENDS Naturals, TLAPS
\* models: integrations/github/host/github.ts
VARIABLES phase, looking, reads, previous, last
Limit == 3

\* words: Begin without a timer or any read.
Init == /\ phase = "new" /\ looking = FALSE /\ reads = 0 /\ previous = 0 /\ last = "idle"

\* code: integrations/github/host/github.ts:104
\* words: Starting the reader performs one baseline read.
Start == /\ phase = "new" /\ phase' = "running" /\ reads' = 1
         /\ previous' = reads /\ last' = "start" /\ UNCHANGED looking

\* code: integrations/github/host/github.ts:106
\* words: A periodic tick can cause a new read only while the window is looking.
Tick == /\ phase = "running" /\ reads < Limit
        /\ previous' = reads /\ reads' = IF looking THEN reads + 1 ELSE reads
        /\ last' = IF looking THEN "visible-tick" ELSE "hidden-tick"
        /\ UNCHANGED <<phase, looking>>

\* code: integrations/github/host/github.ts:106
\* words: The connected-window condition can change without a read.
Visibility == /\ looking' \in BOOLEAN /\ previous' = reads /\ last' = "idle"
              /\ UNCHANGED <<phase, reads>>

\* code: integrations/github/host/github.ts:164
\* words: Closing stops future periodic reads.
Close == /\ phase' = "closed" /\ previous' = reads /\ last' = "idle"
         /\ UNCHANGED <<looking, reads>>

Next == Start \/ Tick \/ Visibility \/ Close

\* words: Ticks without a viewer never increase read count, and the count remains bounded.
Inv == /\ phase \in {"new", "running", "closed"}
       /\ reads \in 0..Limit /\ previous \in 0..Limit
       /\ looking \in BOOLEAN
       /\ (last = "hidden-tick" => reads = previous)
       /\ (last = "visible-tick" => reads = previous + 1)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Limit

THEOREM Preservation == Inv /\ Next => Inv'
<1>1. Inv /\ Start => Inv' BY SMT DEF Inv, Start, Limit
<1>2. Inv /\ Tick => Inv' BY SMT DEF Inv, Tick, Limit
<1>3. Inv /\ Visibility => Inv' BY SMT DEF Inv, Visibility
<1>4. Inv /\ Close => Inv' BY SMT DEF Inv, Close
<1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Next

THEOREM ClosedNoTick == phase = "closed" => ~Tick
BY SMT DEF Tick
====
