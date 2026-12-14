---- MODULE CanvasFolderWatch ----
\* models: host/src/canvases.ts, host/src/host.ts, host/src/owner.ts
\* words: Follow two possible homes, modeling successful refreshes and attachment failure separately, without file contents or platform event delivery.
EXTENDS Naturals, TLAPS

\* words: The folder watch state and coverage markers for actions that can revisit existing states.
VARIABLES home, watching, attached, watcher, readFollowing, timer, history
\* words: The state tuple includes the coverage markers, which never affect a transition's guard.
vars == <<home, watching, attached, watcher, readFollowing, timer, history>>
\* words: No home is open and no watcher or debounce timer is active.
Init == /\ home = 0 /\ watching = FALSE /\ attached = 0 /\ watcher = FALSE
        /\ readFollowing = 0 /\ timer = FALSE /\ history = {}
\* words: Zero means no folder, while one and two stand for distinct homes.
TypeOK == /\ home \in 0..2 /\ watching \in BOOLEAN /\ attached \in 0..2 /\ watcher \in BOOLEAN
          /\ readFollowing \in 0..2 /\ timer \in BOOLEAN /\ history \subseteq {"stop", "poll", "error", "event", "failed"}

\* code: host/src/canvases.ts:189
\* words: Start watching and follow the current home when a folder is available and attachment succeeds.
Watch == /\ ~watching /\ watching' = TRUE /\ attached' = home /\ watcher' = (home # 0)
         /\ UNCHANGED <<home, readFollowing, timer, history>>
\* code: host/src/owner.ts:445
\* words: Replacing or clearing the owner app changes the folder exposed by host/src/host.ts:632 without itself reattaching the watcher.
HomeChange == /\ home' \in 0..2 /\ home' # home
              /\ UNCHANGED <<watching, attached, watcher, readFollowing, timer, history>>
\* code: host/src/canvases.ts:182
\* words: Poll rereads if there is no live watcher for the current home or the last read followed a different attachment.
Poll == /\ ~(watching /\ watcher /\ attached = home /\ readFollowing = attached)
        /\ attached' = (IF watching THEN home ELSE 0) /\ watcher' = (watching /\ home # 0)
        /\ readFollowing' = attached' /\ history' = history \cup {"poll"}
        /\ UNCHANGED <<home, watching, timer>>
\* code: host/src/canvases.ts:290
\* words: A watcher error drops the live handle but retains the old attachment until the next attach attempt.
WatchError == /\ watcher /\ watcher' = FALSE /\ history' = history \cup {"error"}
              /\ UNCHANGED <<home, watching, attached, readFollowing, timer>>
\* code: host/src/canvases.ts:299
\* words: An event from the live watcher schedules or replaces the pending refresh.
Event == /\ watcher /\ timer' = TRUE /\ history' = history \cup {"event"}
         /\ UNCHANGED <<home, watching, attached, watcher, readFollowing>>
\* code: host/src/canvases.ts:301
\* words: The debounce timer fires and refreshes the current folder rather than the one that raised the event.
Debounced == /\ timer /\ timer' = FALSE /\ attached' = (IF watching THEN home ELSE 0)
             /\ watcher' = (watching /\ home # 0) /\ readFollowing' = attached'
             /\ UNCHANGED <<home, watching, history>>
\* code: host/src/canvases.ts:294
\* words: A refresh whose attachment attempt fails leaves no live watcher and records that the read had no attachment.
AttachFailure == /\ watching /\ home # 0 /\ (~watcher \/ attached # home)
                 /\ watcher' = FALSE /\ attached' = 0 /\ readFollowing' = 0
                 /\ history' = history \cup {"failed"} /\ UNCHANGED <<home, watching, timer>>
\* code: host/src/canvases.ts:194
\* words: Stopping closes the watcher, clears the debounce timer and releases the attachment.
Stop == /\ watching /\ watching' = FALSE /\ watcher' = FALSE /\ timer' = FALSE /\ attached' = 0
        /\ history' = history \cup {"stop"} /\ UNCHANGED <<home, readFollowing>>
\* words: Start, home changes, filesystem events, polls, timer callbacks and stop are the modeled transitions.
Next == Watch \/ HomeChange \/ Poll \/ WatchError \/ Event \/ Debounced \/ AttachFailure \/ Stop
\* words: Start with the initial watch state and allow only modeled transitions or stuttering.
Spec == Init /\ [][Next]_vars

\* words: A live watcher requires an active watch and a nonempty attachment, which may still be the previous home.
WatcherHasFolder == watcher => watching /\ attached # 0
\* words: A stopped watch has neither a live watcher, a pending refresh nor a folder attachment.
StoppedHasNoWatch == ~watching => ~watcher /\ ~timer /\ attached = 0
\* words: The induction maintains both watcher rules together.
Safe == WatcherHasFolder /\ StoppedHasNoWatch

\* words: Both watcher rules hold before the first action.
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe, WatcherHasFolder, StoppedHasNoWatch

\* words: Each modeled transition preserves both watcher rules.
THEOREM StepSafe == Safe /\ [Next]_vars => Safe'
<1>1. ASSUME Safe, [Next]_vars PROVE Safe'
  <2>1. Watch => Safe' BY DEF Watch, Safe, WatcherHasFolder, StoppedHasNoWatch
  <2>2. HomeChange => Safe' BY <1>1 DEF HomeChange, Safe, WatcherHasFolder, StoppedHasNoWatch
  <2>3. Poll => Safe' BY <1>1 DEF Poll, Safe, WatcherHasFolder, StoppedHasNoWatch
  <2>4. WatchError => Safe' BY <1>1 DEF WatchError, Safe, WatcherHasFolder, StoppedHasNoWatch
  <2>5. Event => Safe' BY <1>1 DEF Event, Safe, WatcherHasFolder, StoppedHasNoWatch
  <2>6. Debounced => Safe' BY <1>1 DEF Debounced, Safe, WatcherHasFolder, StoppedHasNoWatch
  <2>7. AttachFailure => Safe' BY DEF AttachFailure, Safe, WatcherHasFolder, StoppedHasNoWatch
  <2>8. Stop => Safe' BY DEF Stop, Safe, WatcherHasFolder, StoppedHasNoWatch
  <2>9. UNCHANGED vars => Safe' BY <1>1 DEF vars, Safe, WatcherHasFolder, StoppedHasNoWatch
  <2>10. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <1>1 DEF Next
<1>2. QED BY <1>1

\* words: The watcher rules hold throughout every modeled behavior.
THEOREM AlwaysSafe == Spec => []Safe
BY InitSafe, StepSafe, PTL DEF Spec
====
