---- MODULE ReviewRatingCaps ----
EXTENDS Integers, TLAPS
\* models: packages/change-review/src/needs.ts
VARIABLE raw, high, rating
\* words: A rating is a whole number from one to ten.
Scores == 1..10
\* words: A high-risk part limits the safety rating to five.
Cap(n, h) == IF h /\ n > 5 THEN 5 ELSE n
\* words: Initially a low rating needs no cap.
Init == /\ raw = 1 /\ high = FALSE /\ rating = 1
\* code: packages/change-review/src/needs.ts:123
\* words: Each answer retains its safety rating only up to the measured cap.
Rate == \E n \in Scores, h \in BOOLEAN:
    /\ raw' = n /\ high' = h /\ rating' = Cap(n,h)
\* words: An answer replaces the previous rating.
Next == Rate
\* words: The stored rating never exceeds the input or the high-risk limit.
Safe == /\ rating <= raw /\ (high => rating <= 5)
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe
THEOREM RateSafe == Rate => Safe'
BY DEF Rate, Safe, Cap, Scores
====
