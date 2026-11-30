---- MODULE ReviewHighlightChunks ----
\* models: ui/src/features/review/code/highlight-core.ts
EXTENDS Integers, TLC, TLAPS
VARIABLE delivered
vars == <<delivered>>
\* words: A sampled file has five lines and two lines per chunk.
Total == 5
Chunk == 2
\* words: Each chunk extends the delivered prefix by at most its size.
EndOf(n) == IF n + Chunk < Total THEN n + Chunk ELSE Total
\* words: No highlighted lines are delivered initially.
Init == delivered = 0
\* code: ui/src/features/review/code/highlight-core.ts:82
\* words: The next chunk begins where the previous one ended.
NextChunk == /\ delivered < Total /\ delivered' = EndOf(delivered)
\* code: ui/src/features/review/code/highlight-core.ts:71
\* words: A plain file yields every line at once.
Plain == /\ delivered = 0 /\ delivered' = Total
\* words: The consumer receives either a chunk or the entire plain file.
Next == NextChunk \/ Plain
\* words: Delivered lines are always a prefix within the file.
Prefix == delivered \in 0..Total
\* words: Delivery starts empty and progresses through the file.
Spec == Init /\ [][Next]_vars
\* words: The initial delivered prefix is valid.
THEOREM InitialPrefix == Init => Prefix
BY DEF Init, Prefix, Total
\* words: Delivery preserves a valid prefix and never moves backwards.
THEOREM PreservePrefix == Prefix /\ [Next]_vars => Prefix' /\ delivered' >= delivered
BY DEF Prefix, Next, NextChunk, Plain, EndOf, Total, Chunk, vars
====
