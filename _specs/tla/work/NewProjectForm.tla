---- MODULE NewProjectForm ----
EXTENDS TLAPS
\* models: ui/src/features/work/new-project.ts
VARIABLES folder, asked, found, picked, words

\* words: The empty form has no current answer or explicit choice.
Init == /\ folder = "empty" /\ asked = "none" /\ found = "missing"
        /\ picked = "none" /\ words = FALSE

\* words: A result belongs to the current nonempty folder only.
Current == folder # "empty" /\ folder = asked

\* words: An explicit kind wins over the inferred kind.
Kind == IF picked # "none" THEN picked
        ELSE IF Current /\ found = "plain" THEN "goal" ELSE "code"

\* words: Add is available only for a current available folder and a described goal.
Ready == Current /\ found \in {"plain", "repo"} /\ (Kind # "goal" \/ words)

\* code: ui/src/features/work/new-project.ts:25
\* words: Typing changes the folder without changing the last answer.
Type == /\ folder' \in {"empty", "a", "b"} /\ UNCHANGED <<asked, found, picked, words>>

\* code: ui/src/features/work/new-project.ts:28
\* words: A lookup returns an answer associated with its original text.
Lookup == /\ asked' \in {"a", "b"} /\ found' \in {"plain", "repo", "missing", "file", "known", "namesake"}
          /\ UNCHANGED <<folder, picked, words>>

\* code: ui/src/features/work/new-project.ts:59
\* words: The user may explicitly select either kind.
Pick == /\ picked' \in {"code", "goal"} /\ UNCHANGED <<folder, asked, found, words>>

\* code: ui/src/features/work/new-project.ts:93
\* words: The description can become blank or nonblank.
Describe == /\ words' \in BOOLEAN /\ UNCHANGED <<folder, asked, found, picked>>

\* words: Only a ready form can submit; the form abstraction does not model backend effects.
Submit == Ready /\ UNCHANGED <<folder, asked, found, picked, words>>

\* words: The form changes by typing, receiving answers, picking, describing or submitting.
Next == Type \/ Lookup \/ Pick \/ Describe \/ Submit

\* words: A stale answer or unavailable folder never enables Add.
Safety == Ready => Current /\ found \in {"plain", "repo"} /\ (Kind = "goal" => words)

\* words: The initial form satisfies the add guard.
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety, Ready, Current, Kind

\* words: Every form transition preserves the add guard.
THEOREM PreserveSafety == Safety /\ Next => Safety'
BY SMT DEF Safety, Next, Type, Lookup, Pick, Describe, Submit, Ready, Current, Kind

\* words: A submit cannot use an answer for different folder text.
THEOREM SubmitCurrent == Submit => folder = asked /\ folder # "empty"
BY SMT DEF Submit, Ready, Current
====
