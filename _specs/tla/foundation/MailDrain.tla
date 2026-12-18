---- MODULE MailDrain ----
\* models: packages/hobkin/src/cli/application.mjs, packages/hobkin/src/cli/background-jobs.mjs, packages/hobkin/src/cli/hobkin-tell.mjs, packages/hobkin/src/cli/hobkins.mjs
\* words: Coalesce directory notifications but not the committed requests. Only a successful claim hands a file to a reader.
EXTENDS Naturals, TLAPS
VARIABLES sent, waiting, taken, answered, withdrawn, active, queued, closed, effect
vars == <<sent, waiting, taken, answered, withdrawn, active, queued, closed, effect>>

\* Three distinct request files allow an arrival before, during and after a pass. Ignore invalid files,
\* temp files and replies. answered counts answer attempts, not transport success. Crash recovery and
\* caller-side handling of an unknown outcome are outside this in-process reader model.
Init == /\ sent = 0 /\ waiting = 0 /\ taken = 0 /\ answered = 0 /\ withdrawn = 0 /\ effect = "initial"
        /\ active = FALSE /\ queued = FALSE /\ closed = FALSE

\* words: A writer commits by rename. Notification is independent: it might be missed.
\* code: packages/hobkin/src/cli/hobkin-tell.mjs:58
Commit == /\ sent < 3 /\ sent' = sent + 1 /\ waiting' = waiting + 1 /\ effect' = "write"
          /\ UNCHANGED <<taken, answered, withdrawn, active, queued, closed>>

\* words: A timeout can withdraw only a file still in the directory.
\* code: packages/hobkin/src/cli/hobkin-tell.mjs:158
Withdraw == /\ waiting > 0 /\ waiting' = waiting - 1 /\ withdrawn' = withdrawn + 1 /\ effect' = "withdraw"
            /\ UNCHANGED <<sent, taken, answered, active, queued, closed>>

\* words: The watcher, a duplicate change and the runner's fallback all request the same drain.
\* code: packages/hobkin/src/cli/application.mjs:797
Signal == /\ ~closed /\ queued' = TRUE /\ effect' = "signal"
          /\ UNCHANGED <<sent, waiting, taken, answered, withdrawn, active, closed>>

\* words: Reserve this reader. Only successful renames leave the directory; a failed claim is retried on a later pass.
\* code: packages/hobkin/src/cli/hobkin-tell.mjs:171
Drain == /\ queued /\ ~active /\ ~closed /\ queued' = FALSE /\ active' = TRUE
         /\ taken' \in 0..waiting /\ waiting' = waiting - taken' /\ effect' = "drain"
         /\ UNCHANGED <<sent, answered, withdrawn, closed>>

\* words: Each claimed request gets its own attempt. New arrivals never replace one already taken.
\* code: packages/hobkin/src/cli/hobkins.mjs:1881
Answer == /\ active /\ taken > 0 /\ taken' = taken - 1 /\ answered' = answered + 1 /\ effect' = "answer"
          /\ UNCHANGED <<sent, waiting, withdrawn, active, queued, closed>>

\* words: A pending signal survives completion of the previous batch.
\* code: packages/hobkin/src/cli/background-jobs.mjs:95
Finish == /\ active /\ taken = 0 /\ active' = FALSE /\ effect' = "finish"
          /\ UNCHANGED <<sent, waiting, taken, answered, withdrawn, queued, closed>>

\* words: Closing drops signals, not files. In-flight claims stay owned until their reader finishes.
\* code: packages/hobkin/src/cli/application.mjs:2870
Close == /\ closed' = TRUE /\ queued' = FALSE /\ effect' = "close"
         /\ UNCHANGED <<sent, waiting, taken, answered, withdrawn, active>>
Next == Commit \/ Withdraw \/ Signal \/ Drain \/ Answer \/ Finish \/ Close
Spec == Init /\ [][Next]_vars
TypeOK == /\ sent \in 0..3 /\ waiting \in Nat /\ taken \in Nat /\ answered \in Nat /\ withdrawn \in Nat
          /\ active \in BOOLEAN /\ queued \in BOOLEAN /\ closed \in BOOLEAN
          /\ effect \in {"initial", "write", "withdraw", "signal", "drain", "answer", "finish", "close"}
\* words: A request is in exactly one group; losing or duplicating a notification cannot consume a request.
Accounted == /\ sent = waiting + taken + answered + withdrawn
             /\ (taken > 0 => active) /\ (closed => ~queued)
Inv == TypeOK /\ Accounted
Retain == /\ (queued /\ ~queued' => closed' \/ (~active /\ active'))
          /\ (active /\ ~active' => taken = 0)
          /\ (closed => closed' /\ (~active => ~active'))
NoLostWake == [][Retain]_vars

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Accounted
LEMMA Preserve == Inv /\ [Next]_vars => Inv' /\ [Retain]_vars
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ [Retain]_vars
  OBVIOUS
<1>1. CASE Commit \/ Withdraw
  BY <1>1, SMT DEF Commit, Withdraw, Inv, TypeOK, Accounted, Retain
<1>2. CASE Signal \/ Close
  BY <1>2, SMT DEF Signal, Close, Inv, TypeOK, Accounted, Retain
<1>3. CASE Drain
  BY <1>3, SMT DEF Drain, Inv, TypeOK, Accounted, Retain
<1>4. CASE Answer \/ Finish
  BY <1>4, SMT DEF Answer, Finish, Inv, TypeOK, Accounted, Retain
<1>5. CASE UNCHANGED vars
  BY <1>5 DEF vars, Inv, TypeOK, Accounted
<1>6. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next
THEOREM AlwaysSafe == Spec => []Inv /\ NoLostWake
  BY Initial, Preserve, PTL DEF Spec, NoLostWake
====
