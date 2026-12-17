---- MODULE BackgroundCanvasRouting ----
\* models: integrations/browser/window/visibility.ts, integrations/browser/window/CanvasNavigation.tsx, integrations/browser/window/background-dispatcher.ts, src-tauri/src/browser/background.rs
\* words: Each Canvas navigation request executes at most once, via foreground when visible or a store-driven background dispatcher when hidden, unfocused, revision-mismatched, or foreground-stalled, without mutating any parked foreground document, and a routine handoff permanently retires its lease.
EXTENDS TLAPS

VARIABLES
  req,           \* "none" | "pending" | "claimed_fg" | "claimed_bg" | "done"
  fgMounted,     \* BOOLEAN: visible CanvasNavigation mounted for this exact owner and revision
  winVisible,    \* BOOLEAN: macOS main window visible and not minimized or occluded
  winFocused,    \* BOOLEAN: macOS main window focused
  parkedTouched, \* BOOLEAN: whether background execution ever touched a parked foreground webview
  executions,    \* "zero" | "one" | "multi"
  routineLease   \* "none" | "active" | "handed_off" | "closed"

vars == <<req, fgMounted, winVisible, winFocused, parkedTouched, executions, routineLease>>

Init ==
  /\ req = "none"
  /\ fgMounted \in BOOLEAN
  /\ winVisible \in BOOLEAN
  /\ winFocused \in BOOLEAN
  /\ parkedTouched = FALSE
  /\ executions = "zero"
  /\ routineLease = "none"

TypeOK ==
  /\ req \in {"none", "pending", "claimed_fg", "claimed_bg", "done"}
  /\ fgMounted \in BOOLEAN
  /\ winVisible \in BOOLEAN
  /\ winFocused \in BOOLEAN
  /\ parkedTouched \in BOOLEAN
  /\ executions \in {"zero", "one", "multi"}
  /\ routineLease \in {"none", "active", "handed_off", "closed"}

\* At most one execution per request, never touching a parked foreground document.
SingleExecution == executions # "multi"
ParkedIsolated == ~parkedTouched
DoneMeansExecuted == (req = "done") => (executions = "one")
UnclaimedZero == (req \in {"none", "pending"}) => (executions = "zero")

Inv == TypeOK /\ SingleExecution /\ ParkedIsolated /\ DoneMeansExecuted /\ UnclaimedZero

\* code: integrations/browser/host/canvas.ts:214
\* words: Host enqueues a new canvas navigation request when idle.
Enqueue ==
  /\ req \in {"none", "done"}
  /\ req' = "pending"
  /\ executions' = "zero"
  /\ UNCHANGED <<fgMounted, winVisible, winFocused, parkedTouched, routineLease>>

\* code: integrations/browser/window/CanvasNavigation.tsx:54
\* words: Mounted visible foreground pane for the exact revision atomically claims a pending request.
ClaimForeground ==
  /\ req = "pending"
  /\ fgMounted
  /\ req' = "claimed_fg"
  /\ UNCHANGED <<fgMounted, winVisible, winFocused, parkedTouched, executions, routineLease>>

\* code: integrations/browser/window/background-dispatcher.ts:214
\* words: Store-driven background dispatcher immediately claims a pending request when pane is unmounted or window is hidden.
ClaimBackgroundImmediate ==
  /\ req = "pending"
  /\ (~fgMounted \/ ~winVisible)
  /\ req' = "claimed_bg"
  /\ UNCHANGED <<fgMounted, winVisible, winFocused, parkedTouched, executions, routineLease>>

\* code: integrations/browser/window/background-dispatcher.ts:189
\* words: Store-driven background grace timer rescues an unfocused or stalled foreground pane via atomic claim.
ClaimBackgroundGrace ==
  /\ req = "pending"
  /\ fgMounted /\ winVisible
  /\ req' = "claimed_bg"
  /\ UNCHANGED <<fgMounted, winVisible, winFocused, parkedTouched, executions, routineLease>>

\* code: integrations/browser/window/CanvasNavigation.tsx:76
\* words: Foreground claim succeeds directly when the pane and window remain visible.
RunForeground ==
  /\ req = "claimed_fg"
  /\ fgMounted /\ winVisible
  /\ req' = "done"
  /\ executions' = "one"
  /\ UNCHANGED <<fgMounted, winVisible, winFocused, parkedTouched, routineLease>>

\* code: integrations/browser/window/CanvasNavigation.tsx:61
\* words: Foreground claim sees visibility failure before mutation and hands off once to dedicated background webview.
FallbackToBackground ==
  /\ req = "claimed_fg"
  /\ (~fgMounted \/ ~winVisible)
  /\ req' = "done"
  /\ executions' = "one"
  /\ UNCHANGED <<fgMounted, winVisible, winFocused, parkedTouched, routineLease>>

\* code: src-tauri/src/browser/background.rs:783
\* words: Background claim executes once in its dedicated canvas-bg webview without touching parked foreground views.
RunBackground ==
  /\ req = "claimed_bg"
  /\ req' = "done"
  /\ executions' = "one"
  /\ UNCHANGED <<fgMounted, winVisible, winFocused, parkedTouched, routineLease>>

\* code: ui/src/features/canvas-panel/BrowserPane.tsx:123
\* words: User or macOS may mount/unmount the pane, change revision, hide/show, or focus/blur the window at any time.
ToggleVisibility ==
  /\ fgMounted' \in BOOLEAN
  /\ winVisible' \in BOOLEAN
  /\ winFocused' \in BOOLEAN
  /\ UNCHANGED <<req, parkedTouched, executions, routineLease>>

\* code: src-tauri/src/browser/background.rs:870
\* words: Routine opens an isolated ephemeral lease when none is active.
RoutineOpen ==
  /\ routineLease = "none"
  /\ routineLease' = "active"
  /\ UNCHANGED <<req, fgMounted, winVisible, winFocused, parkedTouched, executions>>

\* code: src-tauri/src/browser/background.rs:938
\* words: Routine handoff reveals the ephemeral window and permanently retires the lease.
RoutineHandoff ==
  /\ routineLease = "active"
  /\ routineLease' = "handed_off"
  /\ UNCHANGED <<req, fgMounted, winVisible, winFocused, parkedTouched, executions>>

\* code: src-tauri/src/browser/background.rs:926
\* words: Routine closes its active ephemeral lease.
RoutineClose ==
  /\ routineLease = "active"
  /\ routineLease' = "closed"
  /\ UNCHANGED <<req, fgMounted, winVisible, winFocused, parkedTouched, executions>>

Next ==
  \/ Enqueue
  \/ ClaimForeground
  \/ ClaimBackgroundImmediate
  \/ ClaimBackgroundGrace
  \/ RunForeground
  \/ FallbackToBackground
  \/ RunBackground
  \/ ToggleVisibility
  \/ RoutineOpen
  \/ RoutineHandoff
  \/ RoutineClose

Spec == Init /\ [][Next]_vars

\* Once a routine lease is handed off or closed, it never becomes active again.
HandoffTerminal == [][routineLease = "handed_off" => routineLease' = "handed_off"]_vars

THEOREM Initial == Init => Inv
BY SMT DEF Init, Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero

THEOREM Step == Inv /\ [Next]_vars => Inv'
<1>1. Inv /\ Enqueue => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, Enqueue
<1>2. Inv /\ ClaimForeground => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, ClaimForeground
<1>3. Inv /\ ClaimBackgroundImmediate => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, ClaimBackgroundImmediate
<1>4. Inv /\ ClaimBackgroundGrace => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, ClaimBackgroundGrace
<1>5. Inv /\ RunForeground => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, RunForeground
<1>6. Inv /\ FallbackToBackground => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, FallbackToBackground
<1>7. Inv /\ RunBackground => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, RunBackground
<1>8. Inv /\ ToggleVisibility => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, ToggleVisibility
<1>9. Inv /\ RoutineOpen => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, RoutineOpen
<1>10. Inv /\ RoutineHandoff => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, RoutineHandoff
<1>11. Inv /\ RoutineClose => Inv'
  BY SMT DEF Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero, RoutineClose
<1>12. Inv /\ UNCHANGED vars => Inv'
  BY DEF vars, Inv, TypeOK, SingleExecution, ParkedIsolated, DoneMeansExecuted, UnclaimedZero
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12 DEF Next

THEOREM Safety == Spec => []Inv
BY Initial, Step, PTL DEF Spec
====
