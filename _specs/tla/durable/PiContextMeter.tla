---- MODULE PiContextMeter ----
\* models: packages/hobkin/src/cli/context-meter.mjs
\* words: Pi's events, not delayed or missing stats, decide when the meter says Compacting.
EXTENDS TLAPS

\* One turn after its first reading. known distinguishes a measured count from '?'.
\* pending abstracts asking, again and stale. A stale request always has a refresh queued.
VARIABLES phase, shown, known, pending
vars == <<phase, shown, known, pending>>
Init == /\ phase = "working" /\ shown = FALSE /\ known = TRUE /\ pending = "idle"

Queue == CASE pending = "idle" -> "reading"
           [] pending = "stale" -> "stale"
           [] OTHER -> "queued"

\* code: packages/hobkin/src/cli/context-meter.mjs:123
Ask == /\ phase # "finished" /\ pending' = Queue
       /\ UNCHANGED <<phase, shown, known>>

\* A missing answer leaves the display alone. A valid answer can report unknown usage.
\* code: packages/hobkin/src/cli/context-meter.mjs:136
Answer == /\ phase # "finished" /\ pending # "idle"
          /\ pending' = IF pending = "reading" THEN "idle" ELSE "reading"
          /\ UNCHANGED phase
          /\ IF pending = "stale"
                THEN UNCHANGED <<shown, known>>
                ELSE (UNCHANGED <<shown, known>> \/ (shown' = (phase = "compacting") /\ known' \in BOOLEAN))

\* code: packages/hobkin/src/cli/context-meter.mjs:153
Start == /\ phase = "working" /\ phase' = "compacting" /\ shown' = TRUE
         /\ UNCHANGED <<known, pending>>

\* A failed or cancelled attempt keeps the count and any outstanding read.
\* code: packages/hobkin/src/cli/context-meter.mjs:157
End(success) == /\ phase = "compacting" /\ phase' = "working" /\ shown' = FALSE
                /\ known' = (known /\ ~success)
                /\ pending' = IF success /\ pending # "idle" THEN "stale" ELSE Queue

\* The final reading replaces the live display. No late answer is published.
\* code: packages/hobkin/src/cli/context-meter.mjs:169
Finish == /\ phase # "finished" /\ phase' = "finished" /\ shown' = FALSE
          /\ known' \in BOOLEAN /\ pending' = "idle"

Next == Ask \/ Answer \/ Start \/ (\E ok \in BOOLEAN : End(ok)) \/ Finish
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"working", "compacting", "finished"}
          /\ shown \in BOOLEAN /\ known \in BOOLEAN
          /\ pending \in {"idle", "reading", "queued", "stale"}
OnlyWhileCompacting == shown = (phase = "compacting")
NoOldCount == pending = "stale" => ~known
Safe == TypeOK /\ OnlyWhileCompacting /\ NoOldCount
IgnoreStale == (pending = "stale" /\ phase' # "finished") => ~known'
NoRestoredCount == [][IgnoreStale]_vars

THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, TypeOK, OnlyWhileCompacting, NoOldCount
THEOREM Inductive == Safe /\ [Next]_vars => Safe' /\ IgnoreStale
BY SMT DEF IgnoreStale, Safe, TypeOK, OnlyWhileCompacting, NoOldCount, vars, Next, Queue,
           Ask, Answer, Start, End, Finish
THEOREM AlwaysSafe == Spec => []Safe /\ NoRestoredCount
BY PTL, Initial, Inductive DEF Spec, NoRestoredCount
====
