---- MODULE BrowserStatusDisplay ----
\* models: integrations/browser/window/model.ts
VARIABLES status, note
vars == <<status, note>>
\* words: The card receives one of five statuses and an optional message.
Statuses == {"unknown", "missing", "installing", "ready", "failed"}
Notes == {"none", "message"}
\* words: Before the first observation there is no status message.
Init == /\ status = "unknown"
        /\ note = "none"
\* code: integrations/browser/window/model.ts:158
\* words: The card can observe any next status and optional message.
Observe == /\ status' \in Statuses
           /\ note' \in Notes
Next == Observe
\* words: A message is displayed as progress only while installing.
Progress == IF status = "installing" THEN note ELSE "none"
\* words: A message is displayed as failure only when failed.
Failure == IF status = "failed" THEN note ELSE "none"
\* words: The same message cannot be both progress and failure or leak into another status.
Invariant == /\ status \in Statuses
             /\ note \in Notes
             /\ (Progress # "none" => status = "installing")
             /\ (Failure # "none" => status = "failed")
             /\ (Progress = "none" \/ Failure = "none")
THEOREM InitialSafety == Init => Invariant
BY DEF Init, Invariant, Progress, Failure, Statuses, Notes
THEOREM StepSafety == Invariant /\ Next => Invariant'
BY DEF Invariant, Next, Observe, Progress, Failure, Statuses, Notes
====
