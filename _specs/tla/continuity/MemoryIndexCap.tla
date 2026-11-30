---- MODULE MemoryIndexCap ----
EXTENDS Naturals
\* models: packages/hobkin/src/cli/memories.mjs
CONSTANT Cap, Header, Reserve, Total
VARIABLES size, count, done

\* words: Start with the header, before listing any entry.
Init == size = Header /\ count = 0 /\ done = FALSE
\* words: Assume room for the header and the maximum omission notice.
ASSUME Bounds == /\ Cap \in Nat /\ Header \in Nat /\ Reserve \in Nat /\ Total \in Nat
       /\ Header + Reserve <= Cap /\ Total > 0
\* words: While there are entries, append only a complete fitting line, otherwise stop.
\* code: packages/hobkin/src/cli/memories.mjs:1067
Offer == /\ ~done /\ count < Total
         /\ \E piece \in 1..Cap :
              IF size + piece <= (IF count = Total - 1 THEN Cap ELSE Cap - Reserve)
              THEN /\ size' = size + piece /\ count' = count + 1 /\ done' = FALSE
              ELSE /\ size' = size /\ count' = count /\ done' = TRUE
\* words: The complete index ends without an omission notice.
Finish == count = Total /\ ~done /\ done' = TRUE /\ UNCHANGED <<size,count>>
\* words: A completed index stays unchanged.
Stay == done /\ UNCHANGED <<size,count,done>>
Next == Offer \/ Finish \/ Stay
\* words: A partial prefix always leaves room for the omission notice.
Safe == /\ count \in 0..Total /\ size \in Nat /\ size <= Cap
        /\ (count < Total => size + Reserve <= Cap)
THEOREM InitiallySafe == Init => Safe
BY Bounds DEF Init, Safe
THEOREM OfferSafe == Safe /\ Offer => Safe'
BY Bounds DEF Safe, Offer
THEOREM FinishSafe == Safe /\ Finish => Safe'
BY DEF Safe, Finish
THEOREM StaySafe == Safe /\ Stay => Safe'
BY DEF Safe, Stay
====
