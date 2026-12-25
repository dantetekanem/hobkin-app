---- MODULE Coverage ----
\* models: integrations/conference-room/facilitator.ts
\* models: integrations/conference-room/deliberation.ts
\* models: integrations/conference-room/journal-domain.ts
\* models: integrations/conference-room/coordinator.ts
\* models: integrations/conference-room/evidence-review.ts
\* models: integrations/conference-room/contributions.ts
\* models: integrations/conference-room/journal.ts
\* models: packages/hobkin/src/cli/restricted-sessions.mjs
\* words: Specialists submit privately, finish every subject, review the same brief and stop without work in report-only rooms.
EXTENDS Naturals, TLAPS

\* Project the last preparer, two distinct subjects and one late question.
\* screened denotes the full fresh pass. prepared instead means an exact
\* private opening capability bound to every seat before admission. agreed=2
\* abstracts the last independent approval. The journal checks identities.
\* Rejection, evidence gaps and adoption all count as dispositions, not truth.
\* This checks structural completion, not the quality of an author's analysis.
VARIABLES stage, isolated, prior, prepared, noResearch, screened, sealed, shared, total, covered,
          edition, agreed, signedEdition, reportOnly, output, work
policy == <<isolated, prior, reportOnly, prepared, noResearch>>
prep == <<screened, sealed, shared>>
agenda == <<total, covered>>
draft == <<edition, agreed, signedEdition>>
result == <<output, work>>
vars == <<stage, policy, prep, agenda, draft, result>>
Init == /\ stage = "prepare" /\ isolated \in BOOLEAN /\ prior = ~isolated
        /\ reportOnly \in BOOLEAN /\ prepared \in BOOLEAN /\ noResearch \in BOOLEAN
        /\ (prepared => isolated /\ reportOnly /\ ~noResearch)
        /\ (noResearch => ~isolated /\ ~prepared)
        /\ screened = FALSE /\ sealed = FALSE /\ shared = FALSE
        /\ total = 0 /\ covered = 0 /\ edition = 0 /\ agreed = 0 /\ signedEdition = 0
        /\ output = "none" /\ work = FALSE

\* code: integrations/conference-room/facilitator.ts:50
Screen == /\ stage = "prepare" /\ ~prepared /\ ~noResearch /\ ~screened /\ screened' = TRUE
          /\ UNCHANGED <<stage,policy,sealed,shared,agenda,draft,result>>
\* code: integrations/conference-room/journal-domain.ts:210
Seal == /\ stage = "prepare" /\ (screened \/ prepared \/ noResearch) /\ ~sealed /\ sealed' = TRUE
        /\ UNCHANGED <<stage,policy,screened,shared,agenda,draft,result>>
\* code: integrations/conference-room/journal-domain.ts:214
Join == /\ stage = "prepare" /\ sealed /\ shared' = TRUE /\ stage' = "organize"
        /\ UNCHANGED <<policy,sealed,screened,agenda,draft,result>>
\* code: integrations/conference-room/deliberation.ts:34
Organize == /\ stage = "organize" /\ total' = 2 /\ stage' = "live"
            /\ UNCHANGED <<policy,prep,covered,draft,result>>
\* code: integrations/conference-room/deliberation.ts:80
Settle == /\ stage = "live" /\ covered < total /\ covered' = covered + 1
          /\ UNCHANGED <<stage,policy,prep,total,draft,result>>
\* code: integrations/conference-room/deliberation.ts:62
Raise == /\ stage \in {"live","review"} /\ total = 2 /\ total' = 3 /\ stage' = "live"
         /\ agreed' = 0 /\ edition' = 0 /\ signedEdition' = 0
         /\ UNCHANGED <<policy,prep,covered,result>>
\* code: integrations/conference-room/journal-domain.ts:242
Write == /\ stage = "live" /\ total = covered /\ stage' = "review" /\ edition' = 1
         /\ UNCHANGED <<policy,prep,agenda,agreed,signedEdition,result>>
\* code: integrations/conference-room/journal-domain.ts:248
Approve == /\ stage = "review" /\ agreed < 2 /\ agreed' = agreed + 1
           /\ signedEdition' = edition /\ UNCHANGED <<stage,policy,prep,agenda,edition,result>>
\* code: integrations/conference-room/facilitator.ts:190
Correct == /\ stage = "review" /\ agreed < 2 /\ edition = 1
           /\ edition' = 2 /\ agreed' = 0 /\ signedEdition' = 0
           /\ UNCHANGED <<stage,policy,prep,agenda,result>>
\* code: integrations/conference-room/journal-domain.ts:317
Confirm == /\ stage = "review" /\ agreed = 2 /\ stage' = "complete"
           /\ UNCHANGED <<policy,prep,agenda,draft,result>>
\* code: integrations/conference-room/coordinator.ts:189
Publish == /\ stage = "complete" /\ output = "none" /\ output' \in {"sent","failed"}
           /\ UNCHANGED <<stage,policy,prep,agenda,draft,work>>
\* code: integrations/conference-room/coordinator.ts:172
Resume == /\ output = "sent" /\ ~reportOnly /\ ~work /\ work' = TRUE
          /\ UNCHANGED <<stage,policy,prep,agenda,draft,output>>
\* code: integrations/conference-room/journal-domain.ts:335
Cancel == /\ stage \notin {"complete","cancelled"} /\ stage' = "cancelled"
          /\ UNCHANGED <<policy,prep,agenda,draft,result>>

Next == Screen \/ Seal \/ Join \/ Organize \/ Settle \/ Raise \/ Write \/ Approve
        \/ Correct \/ Confirm \/ Publish \/ Resume \/ Cancel
Spec == Init /\ [][Next]_vars
TypeOK == /\ stage \in {"prepare","organize","live","review","complete","cancelled"}
          /\ isolated \in BOOLEAN /\ prior \in BOOLEAN /\ reportOnly \in BOOLEAN
          /\ prepared \in BOOLEAN /\ noResearch \in BOOLEAN /\ sealed \in BOOLEAN /\ screened \in BOOLEAN /\ shared \in BOOLEAN
          /\ covered \in 0..3 /\ total \in 0..3 /\ edition \in 0..2 /\ agreed \in 0..2
          /\ signedEdition \in 0..2 /\ output \in {"none","sent","failed"} /\ work \in BOOLEAN
Private == /\ (isolated => ~prior) /\ (sealed => screened \/ prepared \/ noResearch) /\ (shared => sealed)
           /\ (prepared => isolated /\ reportOnly /\ ~noResearch /\ ~screened)
           /\ (noResearch => ~isolated /\ ~prepared /\ ~screened)
           /\ (stage = "prepare" => ~shared)
           /\ (stage \notin {"prepare","cancelled"} => shared)
Complete == /\ covered <= total /\ (agreed > 0 => signedEdition = edition)
            /\ (stage \in {"prepare","organize"} => total = 0)
            /\ (stage \in {"live","review","complete"} => total >= 2)
            /\ (stage \in {"prepare","organize","live"} => edition = 0 /\ agreed = 0)
            /\ (stage \in {"review","complete"} => covered = total /\ edition > 0)
            /\ (stage = "complete" => agreed = 2)
            /\ (output # "none" => stage = "complete")
            /\ (work => ~reportOnly /\ output = "sent")
Inv == TypeOK /\ Private /\ Complete
THEOREM Holds == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result
<1>2. Inv /\ [Next]_vars => Inv'
<2>1. Inv /\ Screen => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Screen
<2>2. Inv /\ Seal => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Seal
<2>3. Inv /\ Join => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Join
<2>4. Inv /\ Organize => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Organize
<2>5. Inv /\ Settle => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Settle
<2>6. Inv /\ Raise => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Raise
<2>7. Inv /\ Write => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Write
<2>8. Inv /\ Approve => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Approve
<2>9. Inv /\ Correct => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Correct
<2>10. Inv /\ Confirm => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Confirm
<2>11. Inv /\ Publish => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Publish
<2>12. Inv /\ Resume => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Resume
<2>13. Inv /\ Cancel => Inv' BY SMT DEF Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result, Cancel
<2>14. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, Private, Complete, policy, prep, agenda, draft, result
<2>15. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11, <2>12, <2>13, <2>14 DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
