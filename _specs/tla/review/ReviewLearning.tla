---- MODULE ReviewLearning ----
\* models: host/src/review/reviews.ts, host/src/review/assessment.ts, host/src/review/learning.ts, packages/change-review/src/learning.ts, packages/change-review/src/pipeline.ts, packages/hobkin/src/cli/learning/store.mjs
\* words: One local observation and a later lookup of one symbol. A question is fixed at request construction, never a verdict.
EXTENDS TLAPS
VARIABLES enabled, decision, exact, phase, current, checkout, sameProject, differentHead, matched, witnessed, hint
vars == <<enabled, decision, exact, phase, current, checkout, sameProject, differentHead, matched, witnessed, hint>>
query == <<sameProject, differentHead, matched, witnessed, hint>>
Empty == /\ sameProject = FALSE /\ differentHead = FALSE
         /\ matched = FALSE /\ witnessed = FALSE /\ hint = "absent"
Reset == /\ sameProject' = FALSE /\ differentHead' = FALSE
         /\ matched' = FALSE /\ witnessed' = FALSE /\ hint' = "absent"
Accepted == decision \in {"approved", "accepted-merge"}
Init == /\ enabled \in BOOLEAN /\ decision = "none" /\ exact = FALSE
        /\ phase = "empty" /\ current = FALSE /\ checkout = "idle" /\ Empty

\* code: host/src/review/learning.ts:97
\* words: Off disables admission and lookup. Already started writes can finish.
Toggle == /\ enabled' = ~enabled /\ UNCHANGED <<decision, exact, phase, current, checkout>> /\ Reset

\* code: host/src/review/reviews.ts:2884
\* words: Publication, queueing and failed receipts are not acceptance. Exact requires the full, non-carried assessment range and the same pinned repository at admission.
Receipt == /\ phase \in {"empty", "receipt"} \/ (phase = "stored" /\ ~current)
           /\ decision' \in {"approved", "accepted-merge", "published", "queued", "failed"}
           /\ exact' \in BOOLEAN /\ phase' = "receipt" /\ current' = FALSE /\ UNCHANGED <<enabled, checkout>> /\ Reset

\* code: host/src/review/learning.ts:98
\* words: Capture the current generation before storing an eligible example. Only the live host writes this index.
BeginWrite == /\ enabled /\ phase = "receipt" /\ Accepted /\ exact
              /\ phase' = "writing" /\ current' = TRUE /\ UNCHANGED <<enabled, decision, exact, checkout, query>>

\* code: host/src/review/learning.ts:131
\* words: A delayed replacement still bears its original generation, even when a clear raced the write.
Remember == /\ phase = "writing" /\ phase' = "stored" /\ UNCHANGED <<enabled, decision, exact, current, checkout, query>>

\* code: packages/hobkin/src/cli/learning/store.mjs:69
\* words: A fresh generation never equals the previous one. Rolling the separate action log is a stutter.
Clear == /\ current /\ current' = FALSE /\ UNCHANGED <<enabled, decision, exact, phase, checkout>> /\ Reset

\* code: host/src/review/learning.ts:140
\* words: Withdrawal removes the target from the index.
Forget == /\ phase = "stored" /\ phase' = "empty" /\ current' = FALSE /\ decision' = "withdrawn"
          /\ exact' = FALSE /\ UNCHANGED <<enabled, checkout>> /\ Reset

\* code: host/src/review/assessment.ts:1114
\* words: Pin repository identity, not observations. Opt-out, clear and withdrawal can all happen while the run is pending.
Prepare == /\ enabled /\ checkout \in {"idle", "refused", "reviewed"} /\ checkout' = "pending" /\ Reset
           /\ UNCHANGED <<enabled, decision, exact, phase, current>>

\* code: host/src/review/assessment.ts:539
\* words: Reuse requires the selected repository's Git common directory. A foreign tree cannot reach proof or publish a summary.
CheckTree == /\ checkout = "pending" /\ checkout' \in {"ready", "refused"}
             /\ UNCHANGED <<enabled, decision, exact, phase, current, query>>

\* code: packages/change-review/src/pipeline.ts:1236
\* words: At request construction the current repository must match the pin and the index. Repeat tests need a fresh witness.
Request == /\ checkout = "ready" /\ checkout' = "reviewed"
           /\ sameProject' \in BOOLEAN /\ differentHead' \in BOOLEAN /\ matched' \in BOOLEAN /\ witnessed' \in BOOLEAN
           /\ hint' = IF enabled /\ phase = "stored" /\ current /\ sameProject' /\ differentHead' /\ matched'
                      THEN IF witnessed' THEN "observed-again" ELSE "not-confirmed"
                      ELSE "absent"
           /\ UNCHANGED <<enabled, decision, exact, phase, current>>

Next == Toggle \/ Receipt \/ BeginWrite \/ Remember \/ Clear \/ Forget \/ Prepare \/ CheckTree \/ Request
Spec == Init /\ [][Next]_vars
Safe == /\ (phase \in {"writing", "stored"} => Accepted /\ exact)
        /\ (hint # "absent" => checkout = "reviewed" /\ enabled /\ phase = "stored" /\ current /\ sameProject /\ differentHead /\ matched)
        /\ (hint = "observed-again" => witnessed)

LEMMA Initial == Init => Safe
BY SMT DEF Init, Safe, Accepted, Empty

LEMMA Preserve == Safe /\ [Next]_vars => Safe'
<1> SUFFICES ASSUME Safe, [Next]_vars PROVE Safe'
  OBVIOUS
<1>1. CASE Toggle
  BY <1>1, SMT DEF Toggle, Reset, Safe, Accepted
<1>2. CASE Receipt
  BY <1>2, SMT DEF Receipt, Reset, Safe, Accepted
<1>3. CASE BeginWrite
  BY <1>3, SMT DEF BeginWrite, Safe, Accepted, query
<1>4. CASE Remember
  BY <1>4, SMT DEF Remember, Safe, Accepted, query
<1>5. CASE Clear
  BY <1>5, SMT DEF Clear, Reset, Safe, Accepted
<1>6. CASE Forget
  BY <1>6, SMT DEF Forget, Reset, Safe, Accepted
<1>7. CASE Request
  BY <1>7, SMT DEF Request, Safe, Accepted
<1>8. CASE Prepare
  BY <1>8, SMT DEF Prepare, Reset, Safe, Accepted
<1>9. CASE CheckTree
  BY <1>9, SMT DEF CheckTree, Safe, Accepted, query
<1>10. CASE UNCHANGED vars
  BY <1>10, SMT DEF vars, Safe, Accepted
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
BY Initial, Preserve, PTL DEF Spec
====
