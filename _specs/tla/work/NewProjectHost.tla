---- MODULE NewProjectHost ----
EXTENDS TLAPS
\* models: host/src/work-new-project.ts, ui/src/features/work/new-project.ts
VARIABLES disk, seen, called, checked

\* words: The folder is initially available; no lookup has returned and no add has been forwarded.
Init == /\ disk = "plain" /\ seen = "none" /\ called = FALSE /\ checked = "none"

\* words: An available folder is neither missing, a file, known nor a namesake.
Available(s) == s \in {"plain", "repo"}

\* code: host/src/work-new-project.ts:77
\* words: Looking at a folder returns its current category without forwarding an add.
Look == /\ seen' = disk /\ UNCHANGED <<disk, called, checked>>

\* words: The world can change between the client lookup and a new request.
Change == /\ disk' \in {"plain", "repo", "missing", "file", "known", "namesake"}
          /\ UNCHANGED <<seen, called, checked>>

\* code: host/src/work-new-project.ts:115
\* words: The host rechecks the folder and forwards only a currently available one.
Add == /\ checked' = disk /\ called' = Available(disk) /\ UNCHANGED <<disk, seen>>

\* code: ui/src/features/work/new-project.ts:111
\* words: The window submits after an available observation, but the host still checks the current disk category.
Submit == Available(seen) /\ Add

\* words: A request can arrive directly or from the form even if the client has an outdated result.
Next == Look \/ Change \/ Add \/ Submit

\* words: A forwarded request has a recorded available category at its check, regardless of later changes.
Safety == called => Available(checked)

\* words: Every transition preserves that relationship.
THEOREM PreserveSafety == Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Look, Change, Add, Submit, Available

\* words: The initial observation has not forwarded an add.
THEOREM InitialNoCall == Init => ~called
BY SMT DEF Init

\* words: Lookup does not forward a new add.
THEOREM LookReadOnly == Look => called' = called /\ disk' = disk
BY SMT DEF Look

\* words: Even a previously available observation cannot make a refused folder forward an add.
THEOREM FreshCheck == Add /\ ~Available(disk) => ~called'
BY SMT DEF Add, Available

\* words: A forwarded add always had a current available folder at the check.
THEOREM ForwardSafe == Add /\ called' => Available(disk)
BY SMT DEF Add, Available
\* words: The form and host together never forward a request for a folder that became unavailable after the lookup.
THEOREM JointRevalidation == Submit /\ ~Available(disk) => ~called'
BY SMT DEF Submit, Add, Available
====
