---- MODULE GitHubReadCache ----
EXTENDS TLAPS
\* models: integrations/github/host/github.ts
CONSTANT Rows
VARIABLES busy, cached, prior, failed, gone

\* words: No read has started and no rows are cached.
Init == /\ busy = FALSE /\ cached = {} /\ prior = {} /\ failed = FALSE /\ gone = {}

\* code: integrations/github/host/github.ts:116
\* words: Only an idle reader starts a read, recording its cache.
Start == /\ ~busy /\ busy' = TRUE /\ prior' = cached
         /\ UNCHANGED <<cached, failed, gone>>

\* code: integrations/github/host/github.ts:116
\* words: A caller joins an active read without changing its state.
Join == /\ busy /\ UNCHANGED <<busy, cached, prior, failed, gone>>

\* code: integrations/github/host/github.ts:73
\* words: A completed read replaces the cache with its result.
Read == /\ busy /\ busy' = FALSE /\ cached' \in SUBSET (Rows \ gone)
        /\ failed' = FALSE /\ UNCHANGED <<prior, gone>>

\* code: integrations/github/host/github.ts:73
\* words: A failed read preserves the cache.
Fail == /\ busy /\ busy' = FALSE /\ failed' = TRUE
        /\ UNCHANGED <<cached, prior, gone>>

\* code: integrations/github/host/github.ts:133
\* words: A closure notification removes the row immediately from the cache and its remembered snapshot.
Hide == \E r \in Rows : /\ gone' = gone \cup {r}
                       /\ cached' = cached \ {r} /\ prior' = prior \ {r}
                       /\ UNCHANGED <<busy, failed>>

\* code: integrations/github/host/github.ts:158
\* words: Expiration permits a later read to show a row but cannot restore it itself.
Expire == /\ gone' \in SUBSET gone /\ UNCHANGED <<busy, cached, prior, failed>>

\* words: A read starts, joins or completes, or the passive exclusion set changes.
Next == Start \/ Join \/ Read \/ Fail \/ Hide \/ Expire

\* words: An active read or a failed idle read retains the snapshot.
Inv == /\ ((busy \/ failed) => cached = prior)
       /\ cached \cap gone = {}

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv

THEOREM Preservation == Inv /\ Next => Inv'
<1>1. Inv /\ Start => Inv' BY SMT DEF Inv, Start
<1>2. Inv /\ Join => Inv' BY SMT DEF Inv, Join
<1>3. Inv /\ Read => Inv' BY SMT DEF Inv, Read
<1>4. Inv /\ Fail => Inv' BY SMT DEF Inv, Fail
<1>5. Inv /\ Hide => Inv' BY SMT DEF Inv, Hide
<1>6. Inv /\ Expire => Inv' BY SMT DEF Inv, Expire
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next

THEOREM NoSecondStart == busy => ~Start
BY SMT DEF Start
====
