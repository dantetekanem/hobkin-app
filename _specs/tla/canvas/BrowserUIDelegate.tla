---- MODULE BrowserUIDelegate ----
\* models: src-tauri/src/browser/ui_delegate.rs
\* words: Canvas WKUIDelegate resolves every JS dialog completion handler at most once and drains pending dialogs, armed file selections, and child popups cleanly on close, keeping active focus on an open target.
EXTENDS TLAPS

VARIABLES
  closed,        \* BOOLEAN: canvas webview has been closed/uninstalled
  dialog,        \* "idle" | "pending"
  dialogCalls,   \* "zero" | "one" | "multi" (completionHandler invocations for current dialog)
  armedDialog,   \* BOOLEAN: single-shot pre-armed reply waiting for next dialog
  filesState,    \* "none" | "armed" | "consumed" | "disarmed"
  popupOpen,     \* BOOLEAN: at least one managed child popup window is open
  activeTarget,  \* "main" | "popup"
  everSuperseded,\* BOOLEAN: history marker so supersede transition visits distinct states
  everFocusedMain,\* BOOLEAN: history marker so explicit return-to-main transition visits distinct states
  everLateDialog \* BOOLEAN: history marker so post-close dialog rejection visits distinct states

vars == <<closed, dialog, dialogCalls, armedDialog, filesState, popupOpen, activeTarget, everSuperseded, everFocusedMain, everLateDialog>>

Init ==
  /\ closed = FALSE
  /\ dialog = "idle"
  /\ dialogCalls = "zero"
  /\ armedDialog = FALSE
  /\ filesState = "none"
  /\ popupOpen = FALSE
  /\ activeTarget = "main"
  /\ everSuperseded = FALSE
  /\ everFocusedMain = FALSE
  /\ everLateDialog = FALSE

TypeOK ==
  /\ closed \in BOOLEAN
  /\ dialog \in {"idle", "pending"}
  /\ dialogCalls \in {"zero", "one", "multi"}
  /\ armedDialog \in BOOLEAN
  /\ filesState \in {"none", "armed", "consumed", "disarmed"}
  /\ popupOpen \in BOOLEAN
  /\ activeTarget \in {"main", "popup"}
  /\ everSuperseded \in BOOLEAN
  /\ everFocusedMain \in BOOLEAN
  /\ everLateDialog \in BOOLEAN

\* Core safety invariants:
\* 1. Every dialog completionHandler is invoked at most once.
AtMostOnceHandler == dialogCalls # "multi"
\* 2. A pending dialog has not yet invoked its completionHandler.
PendingHasZeroCalls == (dialog = "pending") => (dialogCalls = "zero")
\* 3. Once closed, no dialog stays pending, no armed replies or files remain, and all popups are closed.
ClosedDrained == closed => (dialog = "idle" /\ ~armedDialog /\ filesState = "none" /\ ~popupOpen /\ activeTarget = "main")
\* 4. Active target is never a closed popup.
ValidTarget == (activeTarget = "popup") => popupOpen

Inv == TypeOK /\ AtMostOnceHandler /\ PendingHasZeroCalls /\ ClosedDrained /\ ValidTarget

\* code: src-tauri/src/browser/ui_delegate.rs:188
\* words: Agent pre-arms a single-shot dialog reply while the canvas is open.
ArmDialog ==
  /\ ~closed
  /\ ~armedDialog
  /\ armedDialog' = TRUE
  /\ UNCHANGED <<closed, dialog, dialogCalls, filesState, popupOpen, activeTarget, everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:132
\* words: Incoming JS dialog consumes a pre-armed reply and resolves its completionHandler immediately once.
DialogOpenPreArmed ==
  /\ ~closed
  /\ armedDialog
  /\ dialog = "idle"
  /\ armedDialog' = FALSE
  /\ dialogCalls' = "one"
  /\ UNCHANGED <<closed, dialog, filesState, popupOpen, activeTarget, everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:145
\* words: Incoming JS dialog with no pre-armed reply enters pending state with zero handler calls so far.
DialogOpenPending ==
  /\ ~closed
  /\ ~armedDialog
  /\ dialog = "idle"
  /\ dialog' = "pending"
  /\ dialogCalls' = "zero"
  /\ UNCHANGED <<closed, armedDialog, filesState, popupOpen, activeTarget, everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:145
\* words: A second incoming dialog dismisses the previous pending handler and becomes the new pending dialog.
DialogSupersede ==
  /\ ~closed
  /\ ~armedDialog
  /\ dialog = "pending"
  /\ dialog' = "pending"
  /\ dialogCalls' = "zero"
  /\ everSuperseded' = TRUE
  /\ UNCHANGED <<closed, armedDialog, filesState, popupOpen, activeTarget, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:160
\* words: Human sheet or agent dialog command resolves the pending dialog exactly once.
DialogResolve ==
  /\ dialog = "pending"
  /\ dialog' = "idle"
  /\ dialogCalls' = "one"
  /\ UNCHANGED <<closed, armedDialog, filesState, popupOpen, activeTarget, everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:197
\* words: Agent arms validated local file paths for the next WebKit open-panel callback.
ArmFiles ==
  /\ ~closed
  /\ filesState # "armed"
  /\ filesState' = "armed"
  /\ UNCHANGED <<closed, dialog, dialogCalls, armedDialog, popupOpen, activeTarget, everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:211
\* words: WebKit runOpenPanelWithParameters consumes armed file paths once.
ConsumeFiles ==
  /\ ~closed
  /\ filesState = "armed"
  /\ filesState' = "consumed"
  /\ UNCHANGED <<closed, dialog, dialogCalls, armedDialog, popupOpen, activeTarget, everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:225
\* words: Upload completion disarms any unconsumed armed file selection.
DisarmFiles ==
  /\ ~closed
  /\ filesState = "armed"
  /\ filesState' = "disarmed"
  /\ UNCHANGED <<closed, dialog, dialogCalls, armedDialog, popupOpen, activeTarget, everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:231
\* words: Canvas spawns a managed child popup window while open.
OpenPopup ==
  /\ ~closed
  /\ ~popupOpen
  /\ popupOpen' = TRUE
  /\ UNCHANGED <<closed, dialog, dialogCalls, armedDialog, filesState, activeTarget, everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:242
\* words: Agent focuses an open child popup as the active interaction target.
FocusPopup ==
  /\ ~closed
  /\ popupOpen
  /\ activeTarget = "main"
  /\ activeTarget' = "popup"
  /\ UNCHANGED <<closed, dialog, dialogCalls, armedDialog, filesState, popupOpen, everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:246
\* words: Agent switches active interaction target back to main.
FocusMain ==
  /\ ~closed
  /\ activeTarget = "popup"
  /\ activeTarget' = "main"
  /\ everFocusedMain' = TRUE
  /\ UNCHANGED <<closed, dialog, dialogCalls, armedDialog, filesState, popupOpen, everSuperseded, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:258
\* words: Closing a popup removes it and resets active focus back to main.
ClosePopup ==
  /\ ~closed
  /\ popupOpen
  /\ popupOpen' = FALSE
  /\ activeTarget' = "main"
  /\ UNCHANGED <<closed, dialog, dialogCalls, armedDialog, filesState, everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:268
\* words: Closing the canvas drains any pending dialog, clears armed state, and closes all child popups.
CloseCanvas ==
  /\ ~closed
  /\ closed' = TRUE
  /\ dialog' = "idle"
  /\ dialogCalls' = IF dialog = "pending" THEN "one" ELSE dialogCalls
  /\ armedDialog' = FALSE
  /\ filesState' = "none"
  /\ popupOpen' = FALSE
  /\ activeTarget' = "main"
  /\ UNCHANGED <<everSuperseded, everFocusedMain, everLateDialog>>

\* code: src-tauri/src/browser/ui_delegate.rs:130
\* words: A late dialog arriving after close is immediately dismissed without entering pending state.
DialogAfterClose ==
  /\ closed
  /\ ~everLateDialog
  /\ dialogCalls' = "one"
  /\ everLateDialog' = TRUE
  /\ UNCHANGED <<closed, dialog, armedDialog, filesState, popupOpen, activeTarget, everSuperseded, everFocusedMain>>

Next ==
  \/ ArmDialog
  \/ DialogOpenPreArmed
  \/ DialogOpenPending
  \/ DialogSupersede
  \/ DialogResolve
  \/ ArmFiles
  \/ ConsumeFiles
  \/ DisarmFiles
  \/ OpenPopup
  \/ FocusPopup
  \/ FocusMain
  \/ ClosePopup
  \/ CloseCanvas
  \/ DialogAfterClose

Spec == Init /\ [][Next]_vars

\* Once the canvas UI delegate closes, it never reopens.
ClosedTerminal == [][closed => closed']_vars

THEOREM Initial == Init => Inv
BY SMT DEF Init, Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget

THEOREM Step == Inv /\ [Next]_vars => Inv'
<1>1. Inv /\ ArmDialog => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, ArmDialog
<1>2. Inv /\ DialogOpenPreArmed => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, DialogOpenPreArmed
<1>3. Inv /\ DialogOpenPending => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, DialogOpenPending
<1>4. Inv /\ DialogSupersede => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, DialogSupersede
<1>5. Inv /\ DialogResolve => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, DialogResolve
<1>6. Inv /\ ArmFiles => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, ArmFiles
<1>7. Inv /\ ConsumeFiles => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, ConsumeFiles
<1>8. Inv /\ DisarmFiles => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, DisarmFiles
<1>9. Inv /\ OpenPopup => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, OpenPopup
<1>10. Inv /\ FocusPopup => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, FocusPopup
<1>11. Inv /\ FocusMain => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, FocusMain
<1>12. Inv /\ ClosePopup => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, ClosePopup
<1>13. Inv /\ CloseCanvas => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, CloseCanvas
<1>14. Inv /\ DialogAfterClose => Inv'
  BY SMT DEF Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget, DialogAfterClose
<1>15. Inv /\ UNCHANGED vars => Inv'
  BY DEF vars, Inv, TypeOK, AtMostOnceHandler, PendingHasZeroCalls, ClosedDrained, ValidTarget
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15 DEF Next

THEOREM Safety == Spec => []Inv
BY Initial, Step, PTL DEF Spec
====
