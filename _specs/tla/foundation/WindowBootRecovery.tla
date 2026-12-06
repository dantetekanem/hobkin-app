---- MODULE WindowBootRecovery ----
\* models: ui/public/window-recovery.js, ui/index.html, ui/src/main.tsx, ui/src/start.tsx, ui/src/app/App.tsx, ui/src/app/ChatBoundary.tsx
\* words: The startup panel can recover when the main window cannot draw, independently of its best-effort error history.
EXTENDS Naturals
VARIABLES starting,timer,visible,reason,history
\* words: These values describe the complete bounded state.
vars == <<starting,timer,visible,reason,history>>

\* words: A fresh page arms its deadline and starts with its panel hidden.
Init == starting = TRUE /\ timer = TRUE /\ visible = FALSE /\ reason = "none" /\ history = 0

\* words: A successful write keeps at most eight error entries; a storage failure leaves the old count.
Remember == history' \in {history, IF history < 8 THEN history+1 ELSE 8}

\* words: The timer or a script or window failure shows the panel and cancels the old deadline.
\* code: ui/public/window-recovery.js:25
Fail(r) == r \in {"timeout","script","render"} /\ (r = "timeout" => timer) /\ (r = "script" => starting) /\ starting' = FALSE /\ timer' = FALSE /\ visible' = TRUE /\ reason' = r /\ Remember

\* words: Mounting the app hides the fallback even if a slow start had already timed out.
\* code: ui/src/app/App.tsx:34
Ready == starting' = FALSE /\ timer' = FALSE /\ visible' = FALSE /\ reason' = "none" /\ UNCHANGED history

\* words: The recovery form starts a new page and keeps the persistent error history.
\* code: ui/public/window-recovery.js:10
Reload == visible /\ starting' = TRUE /\ timer' = TRUE /\ visible' = FALSE /\ reason' = "none" /\ UNCHANGED history

\* words: A caught chat error may enter history without replacing the window's recovery controls.
\* code: ui/src/app/ChatBoundary.tsx:24
RecordChat == Remember /\ UNCHANGED <<starting,timer,visible,reason>>

\* words: The model follows the deadline, recovery form, readiness signal and bounded history.
Next == (\E r \in {"timeout","script","render"} : Fail(r)) \/ Ready \/ Reload \/ RecordChat

\* words: Reasons, flags and the history count stay within the representation of the panel.
TypeOK == starting \in BOOLEAN /\ timer \in BOOLEAN /\ visible \in BOOLEAN /\ reason \in {"none","timeout","script","render"} /\ history \in 0..8

\* words: A visible failure has a reason, and the startup deadline is not armed after startup ends.
PanelAndTimer == (visible = (reason # "none")) /\ (timer = starting) /\ (visible => ~timer)
====
