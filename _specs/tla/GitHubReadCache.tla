---- MODULE GitHubReadCache ----
EXTENDS TLAPS
\* models: integrations/github/host/github.ts
CONSTANT Rows
VARIABLES busy, cached, prior, failed

\* words: No read has started and no rows are cached.
Init == /\ busy = FALSE /\ cached = {} /\ prior = {} /\ failed = FALSE

\* code: integrations/github/host/github.ts:116
\* words: Only an idle reader starts a read, recording its cache.
Start == /\ ~busy /\ busy' = TRUE /\ prior' = cached
         /\ UNCHANGED <<cached, failed>>

\* code: integrations/github/host/github.ts:116
\* words: A caller joins an active read without changing its state.
Join == /\ busy /\ UNCHANGED <<busy, cached, prior, failed>>

\* code: integrations/github/host/github.ts:73
\* words: A completed read replaces the cache with its result.
Read == /\ busy /\ busy' = FALSE /\ cached' \in SUBSET Rows
        /\ failed' = FALSE /\ UNCHANGED prior

\* code: integrations/github/host/github.ts:73
\* words: A failed read preserves the cache.
Fail == /\ busy /\ busy' = FALSE /\ failed' = TRUE
        /\ UNCHANGED <<cached, prior>>

\* words: A read starts, joins or completes.
Next == Start \/ Join \/ Read \/ Fail

\* words: An active read or a failed idle read retains the snapshot.
Inv == (busy \/ failed) => cached = prior

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv

THEOREM Preservation == Inv /\ Next => Inv'
BY SMT DEF Inv, Next, Start, Join, Read, Fail

THEOREM NoSecondStart == busy => ~Start
BY SMT DEF Start
====
