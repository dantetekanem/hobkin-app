---- MODULE AntigravityActivity ----
\* models: host/src/antigravity/subagents.ts, host/src/antigravity/harness.ts
\* words: One arbitrary helper row, from its first launch event through the last published snapshot.
EXTENDS TLAPS

\* A call is scoped to run, parent session and toolCallId. Other calls interleave;
\* pending is one representative control call, including one made before launch.
\* Parsing IDs and native receipts is tested at the ACP boundary. A final poll
\* finding a report is ChildResult before retirement, not an unknown outcome.
\* link records identity evidence, not the lifetime of the lookup tables.
\* A native receipt must match the current parent, planner slot, role and prompt.
\* Unmatched, historical, duplicate and late receipts are stuttering steps.
VARIABLES row, visible, launched, pending, evidence, successReport, closed, link
vars == <<row, visible, launched, pending, evidence, successReport, closed, link>>
Live == row = "running"
TypeOK == /\ row \in {"running", "done", "failed", "unknown"}
          /\ visible \in BOOLEAN /\ launched \in BOOLEAN /\ closed \in BOOLEAN
          /\ pending \in {"none", "target", "excluded", "consumed"}
          /\ evidence \in {"none", "answer", "error", "stop", "end"}
          /\ successReport \in BOOLEAN
          /\ link \in {"none", "native", "waiting", "linked"}

Init == /\ row = "running" /\ visible = TRUE /\ launched = FALSE /\ closed = FALSE
        /\ pending = "none" /\ evidence = "none" /\ successReport = FALSE /\ link = "none"

\* code: host/src/antigravity/subagents.ts:542
\* words: An empty ACP completion waits for the parent receipt unless it arrived first. A direct ID wins.
LaunchReceipt == /\ Live /\ ~launched /\ launched' = TRUE
                 /\ link' \in (IF link = "native" THEN {"linked"} ELSE {"waiting", "linked"})
                 /\ UNCHANGED <<row, visible, pending, evidence, successReport, closed>>

\* code: host/src/antigravity/subagents.ts:421
\* words: An early receipt waits for admission; a late one enables reading the child, not reporting success.
NativeReceipt == /\ Live /\ link \in {"none", "waiting"}
                 /\ link' = IF launched THEN "linked" ELSE "native"
                 /\ UNCHANGED <<row, visible, launched, pending, evidence, successReport, closed>>

\* code: host/src/antigravity/subagents.ts:454
\* words: Snapshot membership at request time. A future launch or a different scope cannot be a target.
Request == /\ Live /\ pending \in {"none", "consumed"}
           /\ pending' \in (IF launched THEN {"target", "excluded"} ELSE {"excluded"})
           /\ UNCHANGED <<row, visible, launched, evidence, successReport, closed, link>>

\* code: host/src/antigravity/subagents.ts:461
\* words: Failed, cancelled, ambiguous or unmatched receipts consume the request only.
Reject == /\ pending \in {"target", "excluded"} /\ pending' = "consumed"
          /\ UNCHANGED <<row, visible, launched, evidence, successReport, closed, link>>

\* code: host/src/antigravity/subagents.ts:478
\* words: Only a confirmed targeted stop or authoritative empty roster retires a live, unreported child.
Confirm == /\ Live /\ pending = "target" /\ pending' = "none"
           /\ row' = "unknown" /\ visible' = FALSE /\ evidence' = "stop"
           /\ UNCHANGED <<launched, successReport, closed, link>>

\* code: host/src/antigravity/subagents.ts:537
\* words: A failed or cancelled launch is a failure, never a successful report.
LaunchFailure == /\ Live /\ row' = "failed" /\ visible' = FALSE /\ evidence' = "error"
                 /\ UNCHANGED <<launched, pending, successReport, closed, link>>

\* code: host/src/antigravity/subagents.ts:698
\* words: Only child terminal evidence can publish success. Progress and duplicate deltas stutter.
ChildResult == /\ Live /\ launched /\ link = "linked" /\ successReport = FALSE
               /\ row' \in {"done", "failed"} /\ visible' = FALSE
               /\ evidence' = IF row' = "done" THEN "answer" ELSE "error"
               /\ successReport' = (row' = "done")
               /\ UNCHANGED <<launched, pending, closed, link>>

\* code: host/src/antigravity/subagents.ts:645
\* words: Finish drops pending calls and hides unfinished helpers without claiming a report.
Finish == /\ ~closed /\ closed' = TRUE /\ pending' = "none" /\ visible' = FALSE
          /\ row' = IF Live THEN "unknown" ELSE row
          /\ evidence' = IF Live THEN "end" ELSE evidence
          /\ UNCHANGED <<launched, successReport, link>>

Next == LaunchReceipt \/ NativeReceipt \/ Request \/ Reject \/ Confirm \/ LaunchFailure \/ ChildResult \/ Finish
Spec == Init /\ [][Next]_vars

\* words: A cached snapshot never leaves a terminal helper in the live roster.
Published == (visible <=> Live) /\ (closed => ~visible /\ pending = "none")
\* words: A stop is never inferred from an in-flight launch or from a failed request.
Scoped == /\ (launched <=> link \in {"waiting", "linked"})
          /\ (pending = "target" => launched)
          /\ (evidence = "stop" => launched)
          /\ (row = "unknown" => evidence = "stop" \/ closed)
\* words: A successful report requires a launch and a terminal answer, never just tool completion.
Sound == /\ (successReport <=> row = "done") /\ (successReport => launched /\ link = "linked" /\ evidence = "answer")
         /\ (Live => evidence = "none") /\ (row = "failed" => evidence = "error")
Stable == [][~Live => UNCHANGED <<row, evidence, successReport>>]_vars
Inv == TypeOK /\ Published /\ Scoped /\ Sound

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Published, Scoped, Sound, Live

LEMMA Preserved == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE SMT DEF Inv, TypeOK, Published, Scoped, Sound, Live
<1>1. CASE LaunchReceipt
  BY <1>1 DEF LaunchReceipt
<1>2. CASE Request
  BY <1>2 DEF Request
<1>3. CASE Reject
  BY <1>3 DEF Reject
<1>4. CASE Confirm
  BY <1>4 DEF Confirm
<1>5. CASE LaunchFailure
  BY <1>5 DEF LaunchFailure
<1>6. CASE ChildResult
  BY <1>6 DEF ChildResult
<1>7. CASE Finish
  BY <1>7 DEF Finish
<1>8. CASE UNCHANGED vars
  BY <1>8 DEF vars
<1>9. CASE NativeReceipt
  BY <1>9 DEF NativeReceipt
<1>10. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9 DEF Next

THEOREM AlwaysSafe == Spec => []Inv
  BY Initial, Preserved, PTL DEF Spec
====
