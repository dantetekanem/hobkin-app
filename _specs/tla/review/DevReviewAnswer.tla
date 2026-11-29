---- MODULE DevReviewAnswer ----
\* models: shared/review/assessment.ts, ui/src/features/work/review-badge.ts
VARIABLES level, answer
\* words: The summary has a level and an optional explicit deploy answer.
vars == <<level, answer>>
Levels == {"safe", "mid", "high"}
Answers == {"absent", "safe", "risky"}
\* words: A legacy summary derives its answer from level.
Deploy == IF answer = "absent" THEN IF level = "high" THEN "risky" ELSE "safe" ELSE answer
\* words: The card starts with a legacy safe summary.
Init == level = "safe" /\ answer = "absent"
\* words: A legacy summary arrives.
\* code: shared/review/assessment.ts:46
Legacy == level' \in Levels /\ answer' = "absent"
\* words: A summary with an explicit answer arrives.
\* code: ui/src/features/work/review-badge.ts:25
Explicit == level' \in Levels /\ answer' \in {"safe", "risky"}
\* words: Every received summary has the required shape.
TypeOK == level \in Levels /\ answer \in Answers
\* words: Explicit answers take precedence; legacy high summaries are risky.
Correct == (answer # "absent" => Deploy = answer) /\ (answer = "absent" => (Deploy = "risky" <=> level = "high"))
\* words: Either kind of summary can arrive.
Next == Legacy \/ Explicit
\* words: The card follows received summaries.
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => TypeOK
BY DEF Init, TypeOK, Levels, Answers
THEOREM Preservation == TypeOK /\ [Next]_vars => TypeOK'
BY DEF TypeOK, Next, Legacy, Explicit, vars, Levels, Answers
THEOREM AnswerLaw == TypeOK => Correct
BY DEF TypeOK, Correct, Deploy, Levels, Answers
====
