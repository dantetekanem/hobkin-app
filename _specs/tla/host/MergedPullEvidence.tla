---- MODULE MergedPullEvidence ----
\* models: host/src/merged-pulls.ts, host/src/host.ts, host/src/work.ts
\* words: Model Home's open-at-head evidence for one wanted repository and pull, two connection generations and a monotonic bounded clock; cadence, shutdown and settlement are out of scope.
EXTENDS Naturals, TLAPS

\* words: Track the current connection, the pending request stamp and the retained positive observation.
VARIABLES gen, now, started, sentAt, seenGen, seenAt, head, history
\* words: These variables describe the cache and its pending survey, plus coverage markers.
vars == <<gen, now, started, sentAt, seenGen, seenAt, head, history>>
\* words: The initial connection has no pending request and no cached observation.
Init == /\ gen = 1 /\ now = 0 /\ started = 0 /\ sentAt = 0
        /\ seenGen = 0 /\ seenAt = 0 /\ head = 0 /\ history = {}
\* words: Four clock values and two heads suffice to exercise expiry and replacement; zero marks absence, and history only distinguishes clears in coverage.
TypeOK == /\ gen \in 1..2 /\ now \in 0..3 /\ started \in 0..2 /\ sentAt \in 0..3
          /\ seenGen \in 0..2 /\ seenAt \in 0..3 /\ head \in 0..2
          /\ history \subseteq {"expired", "empty", "stale", "failed"}

\* code: host/src/merged-pulls.ts:195
\* words: Time can advance while a survey is pending.
Tick == /\ now < 3 /\ now' = now + 1
        /\ UNCHANGED <<gen, started, sentAt, seenGen, seenAt, head, history>>
\* code: host/src/merged-pulls.ts:197
\* words: An admitted survey captures its generation and request time before awaiting results.
Begin == /\ started = 0 /\ started' = gen /\ sentAt' = now
         /\ UNCHANGED <<gen, now, seenGen, seenAt, head, history>>
\* code: host/src/merged-pulls.ts:121
\* words: Losing the last window invalidates the cache, even while a survey is pending.
Invalidate == /\ gen = 1 /\ gen' = 2 /\ seenGen' = 0 /\ seenAt' = 0 /\ head' = 0
              /\ UNCHANGED <<started, sentAt, now, history>>
\* code: host/src/merged-pulls.ts:213
\* words: A current survey publishes an open head with the time it was requested, not the time it returned.
Publish(h) == /\ started = gen /\ h \in 1..2 /\ head' = h
              /\ seenGen' = started /\ seenAt' = sentAt /\ started' = 0
              /\ UNCHANGED <<gen, now, sentAt, history>>
\* code: host/src/merged-pulls.ts:214
\* words: A current survey without an open head removes the old observation.
Empty == /\ started = gen /\ head' = 0 /\ seenGen' = 0 /\ seenAt' = 0 /\ started' = 0
         /\ history' = history \cup {"empty"} /\ UNCHANGED <<gen, now, sentAt>>
\* code: host/src/merged-pulls.ts:203
\* words: A failed current survey removes the old observation.
Fail == /\ started = gen /\ head' = 0 /\ seenGen' = 0 /\ seenAt' = 0 /\ started' = 0
        /\ history' = history \cup {"failed"} /\ UNCHANGED <<gen, now, sentAt>>
\* code: host/src/merged-pulls.ts:207
\* words: A survey from a disconnected generation finishes without changing the observation.
Stale == /\ started # 0 /\ started # gen /\ started' = 0 /\ history' = history \cup {"stale"}
         /\ UNCHANGED <<gen, now, sentAt, seenGen, seenAt, head>>
\* code: host/src/merged-pulls.ts:154
\* words: A read prunes evidence at its two-tick lifetime, even while a survey is pending.
Expire == /\ head # 0 /\ now >= seenAt + 2 /\ head' = 0 /\ seenGen' = 0 /\ seenAt' = 0
          /\ history' = history \cup {"expired"} /\ UNCHANGED <<gen, now, started, sentAt>>
\* words: Time, invalidation and expiry can interleave with a pending survey.
Next == Tick \/ Begin \/ Invalidate \/ (\E h \in 1..2 : Publish(h)) \/ Empty \/ Fail \/ Stale \/ Expire
\* words: Start without evidence, then take cache transitions or leave the state unchanged.
Spec == Init /\ [][Next]_vars

\* words: A retained head belongs to the current connection and was requested no later than now.
CurrentGenerationOnly == head # 0 => seenGen = gen /\ seenAt <= now
\* words: The active or last request's recorded start is never in the future.
RequestNotFuture == sentAt <= now
\* words: Safety follows by preserving both the cache rule and its request-time premise.
Inv == TypeOK /\ CurrentGenerationOnly /\ RequestNotFuture

\* words: Every reachable state preserves the cache rule, the timestamp premise and the state bounds.
THEOREM AlwaysSafe == Spec => []Inv
<1>1. Init => Inv
  BY DEF Init, Inv, TypeOK, CurrentGenerationOnly, RequestNotFuture
<1>2. Inv /\ [Next]_vars => Inv'
  <2>1. Inv /\ Tick => Inv'
    BY DEF Inv, Tick, TypeOK, CurrentGenerationOnly, RequestNotFuture
  <2>2. Inv /\ Begin => Inv'
    BY DEF Inv, Begin, TypeOK, CurrentGenerationOnly, RequestNotFuture
  <2>3. Inv /\ Invalidate => Inv'
    BY DEF Inv, Invalidate, TypeOK, CurrentGenerationOnly, RequestNotFuture
  <2>4. \A h \in 1..2 : Inv /\ Publish(h) => Inv'
    BY DEF Inv, Publish, TypeOK, CurrentGenerationOnly, RequestNotFuture
  <2>5. Inv /\ Empty => Inv'
    BY DEF Inv, Empty, TypeOK, CurrentGenerationOnly, RequestNotFuture
  <2>6. Inv /\ Fail => Inv'
    BY DEF Inv, Fail, TypeOK, CurrentGenerationOnly, RequestNotFuture
  <2>7. Inv /\ Stale => Inv'
    BY DEF Inv, Stale, TypeOK, CurrentGenerationOnly, RequestNotFuture
  <2>8. Inv /\ Expire => Inv'
    BY DEF Inv, Expire, TypeOK, CurrentGenerationOnly, RequestNotFuture
  <2>9. Inv /\ UNCHANGED vars => Inv'
    BY DEF Inv, vars, TypeOK, CurrentGenerationOnly, RequestNotFuture
  <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9 DEF Next
<1> QED BY <1>1, <1>2, PTL DEF Spec
====
