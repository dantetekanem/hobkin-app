---- MODULE GradesBridgeTarget ----
\* models: host/src/review/grades.ts, host/src/review/seat.ts
\* words: Unified grade forwarding resolves change and linked pull targets to one change key, fences stale in-flight completions across withdrawals, and leaves STALE_SURVEY_HEAD retryable.
EXTENDS Naturals, TLAPS

\* words: Generation counter, cached outcome state, in-flight send stage/generation, and whether a pull target resolves to the change.
VARIABLES gen, cache, stage, sendGen, sendKind, linked, history
\* words: All modeled state variables.
vars == <<gen, cache, stage, sendGen, sendKind, linked, history>>

\* words: Bounded generation domain (at most two withdrawals in the model check).
Gens == 0..2
\* words: Cached bridge state for the resolved change key.
CacheStates == {"none", "recorded", "refused", "unavailable"}
\* words: Lifecycle stage of one in-flight send call.
Stages == {"idle", "loading", "recording"}
\* words: Review target kinds that may enter GradesBridge.
Targets == {"change", "pull"}

\* words: Every variable stays within its finite type domain.
TypeOK == /\ gen \in Gens
          /\ cache \in CacheStates
          /\ stage \in Stages
          /\ sendGen \in Gens
          /\ sendKind \in Targets
          /\ linked \in BOOLEAN
          /\ history \subseteq {"skipUnlinked", "skipStaleLoad", "skipStaleWrite", "retryStaleHead"}

\* words: Initially no withdrawal occurred, cache is empty, no send is in flight, and the pull target is unlinked.
Init == /\ gen = 0
        /\ cache = "none"
        /\ stage = "idle"
        /\ sendGen = 0
        /\ sendKind = "change"
        /\ linked = FALSE
        /\ history = {}

\* code: host/src/review/seat.ts:310
\* words: A pull request becomes linked to the finished Work change once Work records its PR URL.
LinkPull == /\ ~linked
            /\ linked' = TRUE
            /\ UNCHANGED <<gen, cache, stage, sendGen, sendKind, history>>

\* code: host/src/review/grades.ts:138
\* words: A send for an unlinked pull target skips cleanly without touching cache or starting I/O.
SendUnlinkedPull == /\ stage = "idle"
                    /\ ~linked
                    /\ "skipUnlinked" \notin history
                    /\ history' = history \cup {"skipUnlinked"}
                    /\ UNCHANGED <<gen, cache, stage, sendGen, sendKind, linked>>

\* code: host/src/review/grades.ts:146
\* words: Begin sending verified grades for either the change target or its linked pull target when not already cached.
StartSend(kind) == /\ stage = "idle"
                   /\ cache \in {"none", "unavailable"}
                   /\ (kind = "change" \/ linked)
                   /\ stage' = "loading"
                   /\ sendGen' = gen
                   /\ sendKind' = kind
                   /\ UNCHANGED <<gen, cache, linked, history>>

\* code: host/src/review/grades.ts:148
\* words: Runtime import completes with a matching generation and enters recordGrades.
LoadRuntimeOk == /\ stage = "loading"
                 /\ sendGen = gen
                 /\ stage' = "recording"
                 /\ UNCHANGED <<gen, cache, sendGen, sendKind, linked, history>>

\* code: host/src/review/grades.ts:148
\* words: Runtime import finishes after a withdrawal bumped gen, so the stale send aborts cleanly.
LoadRuntimeStale == /\ stage = "loading"
                    /\ sendGen # gen
                    /\ stage' = "idle"
                    /\ history' = history \cup {"skipStaleLoad"}
                    /\ UNCHANGED <<gen, cache, sendGen, sendKind, linked>>

\* code: host/src/review/grades.ts:151
\* words: Runtime has no recordGrades export; store unavailable so later calls can retry.
LoadRuntimeUnavailable == /\ stage = "loading"
                          /\ sendGen = gen
                          /\ stage' = "idle"
                          /\ cache' = "unavailable"
                          /\ UNCHANGED <<gen, sendGen, sendKind, linked, history>>

\* code: host/src/review/grades.ts:159
\* words: recordGrades succeeds under the current generation and caches recorded.
RecordOk == /\ stage = "recording"
            /\ sendGen = gen
            /\ stage' = "idle"
            /\ cache' = "recorded"
            /\ UNCHANGED <<gen, sendGen, sendKind, linked, history>>

\* code: host/src/review/grades.ts:163
\* words: recordGrades fails with STALE_SURVEY_HEAD under the current generation, clearing cache for retry.
RecordStaleHead == /\ stage = "recording"
                   /\ sendGen = gen
                   /\ stage' = "idle"
                   /\ cache' = "none"
                   /\ history' = history \cup {"retryStaleHead"}
                   /\ UNCHANGED <<gen, sendGen, sendKind, linked>>

\* code: host/src/review/grades.ts:164
\* words: recordGrades fails with a permanent refusal under the current generation and caches refused.
RecordRefused == /\ stage = "recording"
                 /\ sendGen = gen
                 /\ stage' = "idle"
                 /\ cache' = "refused"
                 /\ UNCHANGED <<gen, sendGen, sendKind, linked, history>>

\* code: host/src/review/grades.ts:157
\* words: recordGrades settles after a withdrawal bumped gen, so it discards its stale result without poisoning cache.
RecordStaleGen == /\ stage = "recording"
                  /\ sendGen # gen
                  /\ stage' = "idle"
                  /\ history' = history \cup {"skipStaleWrite"}
                  /\ UNCHANGED <<gen, cache, sendGen, sendKind, linked>>

\* code: host/src/review/grades.ts:123
\* words: Withdrawing grades via either target bumps the shared key generation and clears any cached outcome.
Withdraw(kind) == /\ gen < 2
                  /\ (kind = "change" \/ linked)
                  /\ gen' = gen + 1
                  /\ cache' = "none"
                  /\ UNCHANGED <<stage, sendGen, sendKind, linked, history>>

\* words: Next-state relation over all bridge transitions.
Next == \/ LinkPull
        \/ SendUnlinkedPull
        \/ \E k \in Targets : StartSend(k)
        \/ LoadRuntimeOk
        \/ LoadRuntimeStale
        \/ LoadRuntimeUnavailable
        \/ RecordOk
        \/ RecordStaleHead
        \/ RecordRefused
        \/ RecordStaleGen
        \/ \E k \in Targets : Withdraw(k)

\* words: Full specification.
Spec == Init /\ [][Next]_vars

\* words: A pull-target send never runs unless the pull target was linked to the change.
LinkedPullOnly == (stage # "idle" /\ sendKind = "pull") => linked

\* words: An in-flight send never holds a generation ahead of the current generation.
SendGenBounded == stage # "idle" => sendGen <= gen

\* words: While an older generation send is still in flight after withdrawal, cache remains cleared.
WithdrawnCacheClear == (stage # "idle" /\ sendGen < gen) => cache = "none"

\* words: Combined inductive safety invariant.
Inv == TypeOK /\ LinkedPullOnly /\ SendGenBounded /\ WithdrawnCacheClear

\* words: Stale generations never write into cache when settling.
NoStaleCacheWrite == [][((stage # "idle" /\ sendGen # gen) => cache' = cache)]_vars

LEMMA InitInv == Init => Inv
  BY DEF Init, Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, Gens, CacheStates, Stages, Targets

LEMMA StepInv == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE LinkPull
  BY <1>1 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, LinkPull, Gens, CacheStates, Stages, Targets
<1>2. CASE SendUnlinkedPull
  BY <1>2 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, SendUnlinkedPull, Gens, CacheStates, Stages, Targets
<1>3. CASE \E k \in Targets : StartSend(k)
  BY <1>3 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, StartSend, Gens, CacheStates, Stages, Targets
<1>4. CASE LoadRuntimeOk
  BY <1>4 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, LoadRuntimeOk, Gens, CacheStates, Stages, Targets
<1>5. CASE LoadRuntimeStale
  BY <1>5 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, LoadRuntimeStale, Gens, CacheStates, Stages, Targets
<1>6. CASE LoadRuntimeUnavailable
  BY <1>6 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, LoadRuntimeUnavailable, Gens, CacheStates, Stages, Targets
<1>7. CASE RecordOk
  BY <1>7 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, RecordOk, Gens, CacheStates, Stages, Targets
<1>8. CASE RecordStaleHead
  BY <1>8 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, RecordStaleHead, Gens, CacheStates, Stages, Targets
<1>9. CASE RecordRefused
  BY <1>9 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, RecordRefused, Gens, CacheStates, Stages, Targets
<1>10. CASE RecordStaleGen
  BY <1>10 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, RecordStaleGen, Gens, CacheStates, Stages, Targets
<1>11. CASE \E k \in Targets : Withdraw(k)
  BY <1>11 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, Withdraw, Gens, CacheStates, Stages, Targets
<1>12. CASE UNCHANGED vars
  BY <1>12 DEF Inv, TypeOK, LinkedPullOnly, SendGenBounded, WithdrawnCacheClear, vars
<1>13. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12 DEF Next

THEOREM BridgeSafety == Spec => []Inv
  BY InitInv, StepInv, PTL DEF Spec

THEOREM StaleFence == Spec => NoStaleCacheWrite
<1>1. Inv /\ [Next]_vars => [((stage # "idle" /\ sendGen # gen) => cache' = cache)]_vars
  BY DEF Inv, TypeOK, SendGenBounded, WithdrawnCacheClear, Next, vars, LinkPull, SendUnlinkedPull, StartSend, LoadRuntimeOk, LoadRuntimeStale, LoadRuntimeUnavailable, RecordOk, RecordStaleHead, RecordRefused, RecordStaleGen, Withdraw
<1>2. QED
  BY BridgeSafety, <1>1, PTL DEF Spec, NoStaleCacheWrite
====
