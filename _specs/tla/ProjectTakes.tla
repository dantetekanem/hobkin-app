---- MODULE ProjectTakes ----
\* models: ui/src/features/projects/model.ts
\* models: ui/src/features/projects/Studio.tsx
\* words: Decisions and comments belong to a take and the file displayed when it was reviewed.
EXTENDS Naturals, TLAPS
VARIABLES take, decision, reviewed, annotated, shown, stamp, markedSource, pinnedSource
vars == <<take, decision, reviewed, annotated, shown, stamp, markedSource, pinnedSource>>

\* Two different file contents suffice to model equality of fingerprints; no bytes are modeled.
\* A note has no external source to replace. It behaves as a single constant source per take.
Choices == {"keep", "revise"}
Sources == {"a", "b", "none"}
TypeOK == /\ take \in Nat /\ take > 0
          /\ decision \in Choices \cup {"open"}
          /\ reviewed \in Nat /\ annotated \in Nat
          /\ shown \in Sources /\ stamp \in Sources
          /\ markedSource \in Sources /\ pinnedSource \in Sources

\* reviewed, annotated and their source witnesses record what was on stage at each action.
Current == /\ IF decision = "open" THEN reviewed = 0 ELSE reviewed = take
           /\ annotated = 0 \/ annotated = take
Bound == /\ reviewed # 0 => (markedSource = stamp /\ stamp # "none")
         /\ annotated # 0 => (pinnedSource = stamp /\ stamp # "none")
Inv == TypeOK /\ Current /\ Bound

\* code: ui/src/features/projects/model.ts:36
Init == /\ take = 1 /\ decision = "open" /\ reviewed = 0 /\ annotated = 0
        /\ shown = "none" /\ stamp = "none" /\ markedSource = "none" /\ pinnedSource = "none"

\* code: ui/src/features/projects/Studio.tsx:55
\* words: Loading, failure, and viewing a replacement never change recorded feedback.
Display == /\ shown' \in Sources
           /\ UNCHANGED <<take, decision, reviewed, annotated, stamp, markedSource, pinnedSource>>

\* code: ui/src/features/projects/model.ts:65
CanReview == shown # "none" /\ (stamp = "none" \/ stamp = shown)

\* code: ui/src/features/projects/model.ts:48
Review(choice) == /\ CanReview /\ stamp' = shown /\ markedSource' = shown
                  /\ decision' = IF decision = choice THEN "open" ELSE choice
                  /\ reviewed' = IF decision = choice THEN 0 ELSE take
                  /\ UNCHANGED <<take, annotated, shown, pinnedSource>>

\* code: ui/src/features/projects/model.ts:44
\* words: Restoring old content is another new take. Old decisions and comments go to history.
Replace == /\ take' = take + 1 /\ decision' = "open" /\ reviewed' = 0 /\ annotated' = 0
           /\ stamp' = "none" /\ shown' = "none" /\ markedSource' = "none" /\ pinnedSource' = "none"

\* code: ui/src/features/projects/Studio.tsx:202
Comment == /\ CanReview /\ stamp' = shown /\ pinnedSource' = shown /\ annotated' = take
           /\ UNCHANGED <<take, decision, reviewed, shown, markedSource>>

Next == Display \/ Replace \/ Comment \/ \E choice \in Choices : Review(choice)
Spec == Init /\ [][Next]_vars
\* Only the model check limits the number of takes.
Small == take <= 4

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Current, Bound, Choices, Sources

LEMMA Preserved == Inv /\ [Next]_vars => Inv'
<1>1. Inv /\ Replace => Inv'
  BY SMT DEF Inv, Replace, TypeOK, Current, Bound, Choices, Sources
<1>2. Inv /\ Comment => Inv'
  BY SMT DEF Inv, Comment, CanReview, TypeOK, Current, Bound
<1>3. ASSUME NEW choice \in Choices, Inv, Review(choice) PROVE Inv'
  BY <1>3, SMT DEF Inv, TypeOK, Current, Bound, Review, CanReview, Choices
<1>4. Inv /\ UNCHANGED vars => Inv'
  BY DEF Inv, TypeOK, Current, Bound, vars
<1>5. Inv /\ Display => Inv'
  BY SMT DEF Inv, Display, TypeOK, Current, Bound
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next

THEOREM Safety == Spec => []Inv
  BY Initial, Preserved, PTL DEF Spec
====
