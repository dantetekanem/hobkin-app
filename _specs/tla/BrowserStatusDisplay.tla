---- MODULE BrowserStatusDisplay ----
\* models: integrations/browser/window/model.ts, integrations/browser/window/home.ts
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
\* words: The card displays an installation prompt only for missing or failed status.
CardPrompt == CASE status = "missing" -> "Install"
                [] status = "failed" -> "Try again"
                [] OTHER -> "none"
\* words: Home contributes a need only for the corresponding missing or failed status.
HomeNeed == IF status \in {"missing", "failed"} THEN TRUE ELSE FALSE
\* words: Home must not display an installation need without a corresponding card prompt.
JointDisplay == HomeNeed <=> CardPrompt # "none"
\* words: The same message cannot be both progress and failure or leak into another status.
Invariant == /\ status \in Statuses
             /\ note \in Notes
             /\ (Progress # "none" => status = "installing")
             /\ (Failure # "none" => status = "failed")
             /\ (Progress = "none" \/ Failure = "none")
             /\ JointDisplay
THEOREM InitialSafety == Init => Invariant
BY DEF Init, Invariant, Progress, Failure, Statuses, Notes, JointDisplay, CardPrompt, HomeNeed
THEOREM StepSafety == Invariant /\ Next => Invariant'
BY DEF Invariant, Next, Observe, Progress, Failure, Statuses, Notes, JointDisplay, CardPrompt, HomeNeed
====
