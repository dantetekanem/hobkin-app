------------------ MODULE YoloBatchSwitch ------------------
\* models: packages/hobkin/src/cli/work/yolo-pass.mjs, packages/hobkin/src/cli/work/yolo.mjs, packages/hobkin/src/cli/work/controls.mjs, packages/hobkin/src/cli/work/tree.mjs, packages/hobkin/src/cli/work/yolo-pulls.mjs
\* words: Two changes on different eligible projects; observe either switch being turned off from the first dispatch until the decision to dispatch the second.
EXTENDS TLAPS
VARIABLES live, work, phase

\* words: Keep all fields together for stuttering steps.
vars == <<live, work, phase>>

\* words: Both switches must allow new work.
EnabledNow == live /\ work

\* words: Each field stays in its finite domain.
TypeOK == /\ live \in BOOLEAN /\ work \in BOOLEAN
          /\ phase \in {"ready", "first", "next", "preflight", "local", "hosted", "rowStopped", "preflightStopped"}

\* words: Both switches are on before either change starts.
Init == live = TRUE /\ work = TRUE /\ phase = "ready"

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:584
\* words: The first eligible merge has started and is awaiting a result.
Begin == /\ phase = "ready" /\ EnabledNow /\ phase' = "first"
         /\ UNCHANGED <<live, work>>

\* words: A revocation can be observed while the first call runs or before the second dispatch.
CanRevoke == phase \in {"first", "next", "preflight"}

\* code: packages/hobkin/src/cli/work/yolo.mjs:225
\* words: The user turns the main YOLO switch off without changing the projects' switches.
Disable == /\ CanRevoke /\ live /\ live' = FALSE
           /\ UNCHANGED <<work, phase>>

\* code: packages/hobkin/src/cli/work/controls.mjs:167
\* words: The user turns Work off without cancelling an active merge.
StopWork == /\ CanRevoke /\ work /\ work' = FALSE
            /\ UNCHANGED <<live, phase>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:597
\* words: The first call settles even if a switch has been turned off.
Settle == /\ phase = "first" /\ phase' = "next"
          /\ UNCHANGED <<live, work>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:572
\* words: A fresh read admits the second eligible row to asynchronous preflight.
Admit == /\ phase = "next" /\ EnabledNow /\ phase' = "preflight"
         /\ UNCHANGED <<live, work>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:563
\* words: The pass stops at the second row if either switch is off.
StopAtRow == /\ phase = "next" /\ ~EnabledNow /\ phase' = "rowStopped"
             /\ UNCHANGED <<live, work>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:580
\* words: The last check refuses dispatch if either switch turned off during preflight.
StopAfterPreflight == /\ phase = "preflight" /\ ~EnabledNow /\ phase' = "preflightStopped"
                      /\ UNCHANGED <<live, work>>

\* code: packages/hobkin/src/cli/work/tree.mjs:567
\* words: The local merge command starts with both switches on.
StartLocal == /\ phase = "preflight" /\ EnabledNow /\ phase' = "local"
              /\ UNCHANGED <<live, work>>

\* code: packages/hobkin/src/cli/work/yolo-pulls.mjs:440
\* words: The hosted merge request starts with both switches on.
StartHosted == /\ phase = "preflight" /\ EnabledNow /\ phase' = "hosted"
               /\ UNCHANGED <<live, work>>

\* words: One source transition occurs at a time.
Next == Begin \/ Disable \/ StopWork \/ Settle \/ Admit \/ StopAtRow \/ StopAfterPreflight \/ StartLocal \/ StartHosted

\* words: Allow every finite prefix and stuttering.
Spec == Init /\ [][Next]_vars

\* words: At the moment the second merge starts, both switches must allow it.
NoStartAfterOff == phase \in {"local", "hosted"} => EnabledNow

\* words: Keep the domains and the dispatch rule together for induction.
Inv == TypeOK /\ NoStartAfterOff

\* words: The initial state and every transition preserve the dispatch rule.
THEOREM Safety == Spec => []NoStartAfterOff
<1>1. Init => Inv
  BY SMT DEF Init, Inv, TypeOK, NoStartAfterOff, EnabledNow
<1>2. Inv /\ [Next]_vars => Inv'
  BY SMT DEF Inv, TypeOK, NoStartAfterOff, EnabledNow, vars, Next,
             Begin, Disable, StopWork, Settle, Admit, StopAtRow, StopAfterPreflight, StartLocal, StartHosted, CanRevoke
<1>3. QED
  BY PTL, <1>1, <1>2 DEF Spec, Inv
====================================================================
