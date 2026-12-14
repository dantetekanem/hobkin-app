---- MODULE CatalogRead ----
\* models: packages/hobkin/src/cli/ui-drive.mjs, host/src/ui-drive-http.ts, host/src/catalog-read.ts, ui/src/features/review/review-journey-drive.ts, ui/src/app/skills-window-drive.ts
\* words: A passive lookup cannot write to the window, even transiently or when its host changes.
EXTENDS TLAPS
VARIABLES request, phase, replaced, effect
vars == <<request, phase, replaced, effect>>
Reads == {"reviews", "skills"}
Opens == {"openReview", "openSkill"}
Done == {"live", "missing", "unavailable", "refused", "history", "opened"}
\* effect records this request's first window write (including sort, tab, focus or canvas),
\* not the final screen. The user can navigate independently of this request.
Init == /\ request = "none" /\ phase = "idle" /\ replaced = FALSE /\ effect = "none"

\* code: packages/hobkin/src/cli/main.mjs:315
Begin == /\ (phase = "idle" \/ phase \in Done)
         /\ request' \in Reads \cup Opens \cup {"saved"}
         /\ phase' = "parsed" /\ replaced' = FALSE /\ effect' = "none"
\* code: packages/hobkin/src/cli/main.mjs:316
Saved == /\ phase = "parsed" /\ request = "saved"
         /\ phase' \in {"history", "unavailable"} /\ UNCHANGED <<request, replaced, effect>>
\* code: packages/hobkin/src/cli/ui-drive.mjs:870
Lookup == /\ phase = "parsed" /\ request \in Reads /\ phase' = "lookup"
          /\ UNCHANGED <<request, replaced, effect>>
\* code: host/src/catalog-read.ts:50
ReplaceOwner == /\ phase = "lookup" /\ ~replaced /\ replaced' = TRUE
                /\ UNCHANGED <<request, phase, effect>>
\* code: host/src/catalog-read.ts:52
Reply == /\ phase = "lookup"
         /\ phase' \in (IF replaced THEN {"unavailable"} ELSE {"live", "missing", "unavailable"})
         /\ UNCHANGED <<request, replaced, effect>>
\* A legacy client can submit a read directly to the window route. Neither dispatch nor paint is admitted.
\* code: host/src/ui-drive-http.ts:64
RejectLegacy == /\ phase = "parsed" /\ request \in Reads /\ phase' = "refused"
                /\ UNCHANGED <<request, replaced, effect>>
\* code: host/src/ui-drive-http.ts:74
Dispatch == /\ phase = "parsed" /\ request \in Opens /\ phase' = "window"
            /\ UNCHANGED <<request, replaced, effect>>
\* code: ui/src/features/review/review-journey-drive.ts:119
OpenReview == /\ phase = "window" /\ request = "openReview"
              /\ effect' = "work" /\ phase' \in {"opened", "unavailable"}
              /\ UNCHANGED <<request, replaced>>
\* code: ui/src/app/skills-window-drive.ts:19
OpenSkill == /\ phase = "window" /\ request = "openSkill"
             /\ effect' = "skills" /\ phase' \in {"opened", "unavailable"}
             /\ UNCHANGED <<request, replaced>>
Next == Begin \/ Saved \/ Lookup \/ ReplaceOwner \/ Reply \/ RejectLegacy \/ Dispatch \/ OpenReview \/ OpenSkill
Spec == Init /\ [][Next]_vars

TypeOK == /\ request \in Reads \cup Opens \cup {"none", "saved"}
          /\ phase \in Done \cup {"idle", "parsed", "lookup", "window"}
          /\ replaced \in BOOLEAN /\ effect \in {"none", "work", "skills"}
OnlyExplicit == /\ (phase = "window" \/ effect # "none" => request \in Opens)
                /\ (effect = "work" => request = "openReview")
                /\ (effect = "skills" => request = "openSkill")
Source == /\ (phase \in {"lookup", "live", "missing"} => request \in Reads)
          /\ (replaced => phase \in {"lookup", "unavailable"})
          /\ (phase = "history" => request = "saved")
Inv == TypeOK /\ OnlyExplicit /\ Source

LEMMA Initial == Init => Inv
BY SMT DEF Init, Inv, TypeOK, Reads, Opens, Done, OnlyExplicit, Source
LEMMA Preserved == Inv /\ [Next]_vars => Inv'
BY SMT DEF Inv, TypeOK, Reads, Opens, Done, OnlyExplicit, Source, Next, vars,
           Begin, Saved, Lookup, ReplaceOwner, Reply, RejectLegacy, Dispatch, OpenReview, OpenSkill
THEOREM Safe == Spec => []Inv
BY Initial, Preserved, PTL DEF Spec
====
