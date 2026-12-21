---- MODULE ReviewSuggestions ----
\* models: packages/change-review/src/pipeline.ts, packages/change-review/src/suggestions.ts, host/src/review/assessment.ts
\* words: Follow one possible improvement draft through review, selection and subsequent reads of its assessment.
EXTENDS Naturals, TLAPS
VARIABLES stage, asked, material, witnessed, duplicate, earlier, kept, exact, carried, valid, shown
vars == <<stage, asked, material, witnessed, duplicate, earlier, kept, exact, carried, valid, shown>>

\* words: Stage 0 is unreviewed, 1 has candidate facts, 2 a saved graph, 3 a host read. Earlier counts higher-priority drafts retained before this one.
TypeOK == /\ stage \in 0..3 /\ earlier \in 0..8
          /\ asked \in BOOLEAN /\ material \in BOOLEAN /\ witnessed \in BOOLEAN
          /\ duplicate \in BOOLEAN /\ kept \in BOOLEAN /\ exact \in BOOLEAN
          /\ carried \in BOOLEAN /\ valid \in BOOLEAN /\ shown \in BOOLEAN
\* words: No assessment and no draft yet.
Init == /\ stage = 0 /\ earlier = 0
        /\ asked = FALSE /\ material = FALSE /\ witnessed = FALSE /\ duplicate = FALSE /\ kept = FALSE
        /\ exact = FALSE /\ carried = FALSE /\ valid = FALSE /\ shown = FALSE

\* code: packages/change-review/src/pipeline.ts:1246
\* words: Model availability, acceptable mid/high impact and fix, exact changed-line witness and selection conflicts are separate facts. An absent or rejected candidate has no material evidence.
Review == /\ stage = 0 /\ stage' = 1
          /\ asked' \in BOOLEAN /\ material' \in BOOLEAN /\ witnessed' \in BOOLEAN
          /\ duplicate' \in BOOLEAN /\ earlier' \in 0..8
          /\ UNCHANGED <<kept, exact, carried, valid, shown>>

\* code: packages/change-review/src/pipeline.ts:1425
\* words: A candidate is retained only behind the model gate, after validation, and if no earlier item used its anchor or text and room remains.
Select == /\ stage = 1 /\ stage' = 2
          /\ kept' = (asked /\ material /\ witnessed /\ ~duplicate /\ earlier < 8)
          /\ UNCHANGED <<asked, material, witnessed, duplicate, earlier, exact, carried, valid, shown>>

\* code: host/src/review/assessment.ts:1222
\* words: Each host read checks the requested base and head against both saved ranges, the carry marker and the persisted draft identity anew.
Read == /\ stage \in 2..3 /\ stage' = 3
        /\ exact' \in BOOLEAN /\ carried' \in BOOLEAN /\ valid' \in BOOLEAN
        /\ shown' = (kept /\ exact' /\ ~carried' /\ valid')
        /\ UNCHANGED <<asked, material, witnessed, duplicate, earlier, kept>>

Next == Review \/ Select \/ Read
Spec == Init /\ [][Next]_vars
\* words: No unsupported, duplicate, or ninth candidate is persisted.
Grounded == kept => (stage >= 2 /\ asked /\ material /\ witnessed /\ ~duplicate /\ earlier + 1 <= 8)
\* words: Every read exposes the retained draft exactly when it is intact and belongs to this non-carried range.
Current == shown = (stage = 3 /\ kept /\ exact /\ ~carried /\ valid)
Inv == TypeOK /\ Grounded /\ Current

THEOREM Initial == Init => Inv
BY SMT DEF Init, Inv, TypeOK, Grounded, Current
THEOREM Preservation == Inv /\ [Next]_vars => Inv'
BY SMT DEF Inv, TypeOK, Grounded, Current, Next, Review, Select, Read, vars
THEOREM Safety == Spec => []Inv
BY Initial, Preservation, PTL DEF Spec
====
