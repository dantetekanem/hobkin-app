---- MODULE ProofFolderWatch ----
\* models: host/src/proofs.ts, host/src/host.ts
\* words: The keeper coalesces scans and polls when it cannot rely on watch events alone. This model tracks live handles, not cleared handles still referenced by the keeper.
EXTENDS Naturals, TLAPS

\* words: Home zero means no home; target records the last attempted home and whether the attempt watched its proofs folder rather than its parent.
VARIABLES home, folderExists, target, watcher, timer, closed, checking, history

\* words: A step that leaves all modeled fields unchanged is a stutter.
vars == <<home, folderExists, target, watcher, timer, closed, checking, history>>

\* words: The constructor schedules an initial scan before any watcher is installed.
Init == /\ home \in 0..2 /\ folderExists \in BOOLEAN /\ target = <<0, FALSE>>
        /\ watcher = FALSE /\ timer = TRUE /\ closed = FALSE /\ checking = FALSE /\ history = {}

\* words: The model bounds homes and uses history only to distinguish action coverage.
TypeOK == /\ home \in 0..2 /\ folderExists \in BOOLEAN
          /\ target \in (0..2) \X BOOLEAN
          /\ watcher \in BOOLEAN /\ timer \in BOOLEAN /\ closed \in BOOLEAN /\ checking \in BOOLEAN
          /\ history \subseteq {"poll", "scan", "failed", "lost", "event", "attach", "folder", "home", "tools"}

\* words: A missing watcher, a watcher on the wrong home, or a checking run can leave changes unreported.
Missable == ~watcher \/ target[1] # home \/ checking

\* words: A request can arm a scan only while the keeper is open and no timer is pending.
CanSchedule == ~closed /\ ~timer

\* words: A nonempty home needs a new attachment when its desired watch target differs from the last attempt.
NewTarget == home # 0 /\ target # <<home, folderExists>>

\* code: host/src/proofs.ts:273
\* words: The polling tick schedules a scan if the watch cannot report all changes.
Poll == /\ CanSchedule /\ Missable /\ timer' = TRUE /\ history' = history \cup {"poll"}
        /\ UNCHANGED <<home, folderExists, target, watcher, closed, checking>>

\* code: host/src/proofs.ts:305
\* words: A scan with no new target consumes its timer without retrying attachment to an unchanged target.
Scan == /\ ~closed /\ timer /\ ~NewTarget /\ timer' = FALSE
        /\ checking' \in (IF home = 0 \/ ~folderExists THEN {FALSE} ELSE BOOLEAN)
        /\ history' = history \cup {"scan"}
        /\ UNCHANGED <<home, folderExists, target, watcher, closed>>

\* code: host/src/proofs.ts:335
\* words: A failed attachment keeps the attempted target but leaves no live watcher and no follow-up timer from attachment.
FailWatch == /\ ~closed /\ timer /\ NewTarget /\ target' = <<home, folderExists>>
             /\ watcher' = FALSE /\ timer' = FALSE
             /\ checking' \in (IF folderExists THEN BOOLEAN ELSE {FALSE})
             /\ history' = history \cup {"failed"}
             /\ UNCHANGED <<home, folderExists, closed>>

\* code: host/src/proofs.ts:343
\* words: A watcher error drops the live watcher without clearing the recorded target.
LostWatch == /\ ~closed /\ watcher /\ watcher' = FALSE /\ history' = history \cup {"lost"}
             /\ UNCHANGED <<home, folderExists, target, timer, closed, checking>>

\* code: host/src/proofs.ts:338
\* words: A relevant notification schedules a scan when none is pending.
Event == /\ CanSchedule /\ watcher /\ timer' = TRUE /\ history' = history \cup {"event"}
         /\ UNCHANGED <<home, folderExists, target, watcher, closed, checking>>

\* code: host/src/proofs.ts:348
\* words: A successful attachment consumes the scan timer and immediately arms one follow-up scan to cover the observation gap.
Recheck == /\ ~closed /\ timer /\ NewTarget /\ target' = <<home, folderExists>>
           /\ watcher' = TRUE /\ timer' = TRUE
           /\ checking' \in (IF folderExists THEN BOOLEAN ELSE {FALSE})
           /\ history' = history \cup {"attach"}
           /\ UNCHANGED <<home, folderExists, closed>>

\* code: host/src/proofs.ts:362
\* words: The proofs folder can appear or disappear before the scan observes it; the filesystem change itself does not arm the timer.
NewFolder == /\ ~closed /\ home # 0 /\ folderExists' = ~folderExists
             /\ history' = history \cup {"folder"}
             /\ UNCHANGED <<home, target, watcher, timer, closed, checking>>

\* code: host/src/host.ts:622
\* words: The owner can expose a different home or no home while the old target is still recorded.
NewHome == /\ ~closed /\ home' \in (0..2) \ {home} /\ folderExists' \in BOOLEAN
           /\ history' = history \cup {"home"}
           /\ UNCHANGED <<target, watcher, timer, closed, checking>>

\* code: host/src/proofs.ts:298
\* words: Tool discovery can request another scan through the same timer gate as a watch event.
ToolsReady == /\ CanSchedule /\ timer' = TRUE /\ history' = history \cup {"tools"}
              /\ UNCHANGED <<home, folderExists, target, watcher, closed, checking>>

\* code: host/src/proofs.ts:318
\* words: Shutdown cancels live handles and stops admitting scans.
Close == /\ ~closed /\ closed' = TRUE /\ timer' = FALSE /\ watcher' = FALSE
         /\ UNCHANGED <<home, folderExists, target, checking, history>>

\* words: Any one of these events can advance the watcher lifecycle.
Next == Poll \/ Scan \/ FailWatch \/ LostWatch \/ Event \/ Recheck \/ NewFolder \/ NewHome \/ ToolsReady \/ Close

\* words: Start with a pending scan and take only modeled steps or stutter.
Spec == Init /\ [][Next]_vars

\* words: When there is no pending scan and the watch cannot catch every change, polling can schedule a scan.
PollingFallbackEnabled == (CanSchedule /\ Missable) => ENABLED Poll

\* words: No scheduling path can arm a scan after shutdown.
ClosedCannotSchedule == closed => ~ENABLED (Poll \/ Event \/ Recheck \/ ToolsReady)

\* words: Once closed, neither a live watch nor a pending scan remains.
ClosedResourcesReleased == closed => (~timer /\ ~watcher)

\* words: The model starts safe and every transition preserves the closed keeper's released handles.
THEOREM Spec => []ClosedResourcesReleased
<1>1. Init => ClosedResourcesReleased
  BY DEF Init, ClosedResourcesReleased
<1>2. ClosedResourcesReleased /\ [Next]_vars => ClosedResourcesReleased'
  BY DEF ClosedResourcesReleased, Next, vars, CanSchedule, Poll, Scan, FailWatch,
         LostWatch, Event, Recheck, NewFolder, NewHome, ToolsReady, Close
<1>3. QED
  BY <1>1, <1>2, PTL DEF Spec
====
