---- MODULE WorkReadScope ----
\* models: packages/hobkin/src/cli/work/one-read.mjs, packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/director.mjs, packages/hobkin/src/cli/work/commands.mjs, packages/hobkin/src/cli/work/reads.mjs, packages/hobkin/src/cli/work/proofs.mjs, packages/hobkin/src/cli/work/unmerged.mjs
\* words: A synchronous Work look shares a cached record with a nested look; a local write invalidates that key.
EXTENDS Naturals
VARIABLES depth,source,cached,observed,atRead,everLeft
\* words: These values describe the bounded state; everLeft records coverage only.
vars == <<depth,source,cached,observed,atRead,everLeft>>

\* words: The modeled record has not been delivered or cached.
Init == depth = 0 /\ source = 1 /\ cached = 0 /\ observed = 0 /\ atRead = 0 /\ everLeft = FALSE

\* words: An outer look allocates its cache; a nested look uses the same cache.
\* code: packages/hobkin/src/cli/work/one-read.mjs:12
Enter == depth < 2 /\ depth' = depth+1 /\ cached' = (IF depth = 0 THEN 0 ELSE cached) /\ UNCHANGED <<source,observed,atRead,everLeft>>

\* words: A read returns the cached version on a hit and captures the source on a miss.
\* code: packages/hobkin/src/cli/work/one-read.mjs:23
Read == observed' = (IF depth = 0 \/ cached = 0 THEN source ELSE cached) /\ atRead' = source /\ cached' = (IF depth = 0 THEN 0 ELSE observed') /\ UNCHANGED <<source,depth,everLeft>>

\* words: An appended local record advances its modeled version and drops that record key from the active cache.
\* code: packages/hobkin/src/cli/work/store.mjs:152
Write == source' = 3-source /\ cached' = 0 /\ UNCHANGED <<depth,observed,atRead,everLeft>>

\* words: The outer return discards its cache even on an exception; a nested return keeps its parent's cache.
\* code: packages/hobkin/src/cli/work/one-read.mjs:17
Leave == depth > 0 /\ depth' = depth-1 /\ cached' = (IF depth = 1 THEN 0 ELSE cached) /\ everLeft' = TRUE /\ UNCHANGED <<source,observed,atRead>>

\* words: The bound is one record and two synchronous levels, excluding cross-process changes and cross-tick reuse.
Next == Enter \/ Read \/ Write \/ Leave

\* words: Record values are one or two, with zero reserved for an empty slot.
TypeOK == depth \in 0..2 /\ source \in 1..2 /\ cached \in 0..2 /\ observed \in 0..2 /\ atRead \in 0..2 /\ everLeft \in BOOLEAN

\* words: The delivered version equals the version at that read and no active cache escapes the outer scope.
NoStaleLocalRead == observed = atRead /\ (depth = 0 => cached = 0)
====
