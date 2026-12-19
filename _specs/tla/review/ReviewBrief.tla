---- MODULE ReviewBrief ----
\* models: ui/src/features/review/panel/brief.ts, ui/src/features/review/panel/comparison.ts, ui/src/features/review/panel/defense.ts, ui/src/features/review/state/session.ts, ui/src/features/review/story/story.ts, ui/src/features/review/story/pager.ts
\* words: Named topics and evidence keep the numbered guide and its return position. Back restores that stop without new visits.
EXTENDS TLAPS

\* One comparison after folding. Walk abstracts arrows, digits and direct jumps by
\* destination; review-brief.test.ts checks their order against the actual session.
CONSTANTS Details, Opening, Guided
ASSUME Valid == Opening \notin Details /\ Guided \subseteq Details
\* step is the selected catalogue topic; anchor is the stop reported by the guide.
\* chosen records explicit visits, returned distinguishes restored views for coverage.
\* One fixed review. Alternate represents a second input; refreshing opens a new snapshot.
VARIABLES step, anchor, route, away, seen, chosen, returned, reference, bookmarked, alternate, savedInput
vars == <<step, anchor, route, away, seen, chosen, returned, reference, bookmarked, alternate, savedInput>>
TypeOK == /\ step \in Details \cup {Opening}
          /\ anchor \in Details \cup {Opening}
          /\ route \subseteq Details
          /\ away \in {"here", "map", "evidence"}
          /\ seen \subseteq Details \cup {Opening}
          /\ chosen \subseteq Details
          /\ returned \in BOOLEAN
          /\ reference \in BOOLEAN
          /\ bookmarked \subseteq Details \cup {Opening}
          /\ alternate \in BOOLEAN /\ savedInput \in BOOLEAN
\* words: A source or test reference is a detour, not a new visit.
ReferenceIsDetour == reference => /\ away = "evidence"
                                  /\ bookmarked = seen
                                  /\ savedInput = alternate
ClearLink == /\ reference' = FALSE /\ bookmarked' = {} /\ savedInput' = FALSE /\ UNCHANGED alternate
\* words: Direct jumps do not read intervening steps.
Deliberate == seen = chosen \cup {Opening}
AtRememberedStep == step \in seen /\ anchor \in seen
\* code: ui/src/features/review/panel/brief.ts:148
\* words: The displayed route never substitutes a topic. The remembered stop is always on that route.
OnRoute == /\ route = Guided
           /\ anchor \in route \cup {Opening}
           /\ (step \in route \cup {Opening} => anchor = step)
Inv == TypeOK /\ Deliberate /\ AtRememberedStep /\ OnRoute /\ ReferenceIsDetour
\* code: ui/src/features/review/story/story.ts:123
Init == /\ step = Opening /\ anchor = Opening /\ route = Guided /\ away = "here" /\ seen = {Opening}
        /\ chosen = {} /\ returned = FALSE /\ reference = FALSE /\ bookmarked = {}
        /\ alternate = FALSE /\ savedInput = FALSE
\* code: ui/src/features/review/panel/comparison.ts:59
Choose == /\ step = Opening /\ away = "here" /\ alternate' = ~alternate
          /\ UNCHANGED <<step, anchor, route, away, seen, chosen, returned, reference, bookmarked, savedInput>>
\* code: ui/src/features/review/state/session.ts:634
Walk(i) == /\ ClearLink /\ i \in route
           /\ step' = i /\ anchor' = i /\ away' = "here" /\ seen' = seen \cup {i}
           /\ chosen' = chosen \cup {i} /\ UNCHANGED <<route, returned>>
\* code: ui/src/features/review/state/session.ts:656
Visit(i) == /\ ClearLink /\ i \notin Guided /\ step' = i /\ away' = "here" /\ seen' = seen \cup {i}
            /\ chosen' = chosen \cup {i} /\ route' = Guided /\ UNCHANGED <<anchor, returned>>
\* code: ui/src/features/review/state/session.ts:688
Map == /\ ClearLink /\ away # "map" /\ away' = "map" /\ UNCHANGED <<step, anchor, route, seen, chosen, returned>>
\* code: ui/src/features/review/state/session.ts:1070
Evidence == /\ ClearLink /\ away' = "evidence" /\ UNCHANGED <<step, anchor, route, seen, chosen, returned>>
\* code: ui/src/features/review/state/session.ts:681
Back == /\ ClearLink /\ (away # "here" \/ step # anchor) /\ away' = "here" /\ returned' = TRUE
        /\ step' = anchor /\ seen' = seen \cup {anchor} /\ UNCHANGED <<anchor, route, chosen>>
\* code: ui/src/features/review/state/session.ts:634
Brief == /\ ClearLink /\ step' = Opening /\ anchor' = Opening /\ away' = "here" /\ seen' = seen \cup {Opening}
         /\ UNCHANGED <<route, chosen, returned>>
\* code: ui/src/features/review/state/session.ts:884
Reference == /\ away = "here" /\ reference' = TRUE /\ bookmarked' = seen /\ away' = "evidence"
             /\ savedInput' = alternate /\ UNCHANGED <<step, anchor, route, seen, chosen, returned, alternate>>
Next == Choose \/ Reference \/ (\E i \in Details : Walk(i)) \/ (\E i \in Details : Visit(i)) \/ Map \/ Evidence \/ Back \/ Brief
Spec == Init /\ [][Next]_vars

LEMMA Start == Init => Inv
  BY Valid DEF Init, Inv, TypeOK, Deliberate, AtRememberedStep, OnRoute, ReferenceIsDetour
LEMMA Keep == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. ASSUME NEW i \in Details, Visit(i) PROVE Inv'
  BY <1>1, Valid DEF Visit, Inv, TypeOK, Deliberate, AtRememberedStep, OnRoute, ReferenceIsDetour, ClearLink
<1>2. CASE Map \/ Evidence
  BY <1>2 DEF Map, Evidence, Inv, TypeOK, Deliberate, AtRememberedStep, OnRoute, ReferenceIsDetour, ClearLink
<1>3. CASE Back
  BY <1>3 DEF Back, Inv, TypeOK, Deliberate, AtRememberedStep, OnRoute, ReferenceIsDetour, ClearLink
<1>4. CASE Brief
  BY <1>4 DEF Brief, Inv, TypeOK, Deliberate, AtRememberedStep, OnRoute, ReferenceIsDetour, ClearLink
<1>5. CASE UNCHANGED vars
  BY <1>5 DEF vars, Inv, TypeOK, Deliberate, AtRememberedStep, OnRoute, ReferenceIsDetour
<1>6. ASSUME NEW i \in Details, Walk(i) PROVE Inv'
  BY <1>6 DEF Walk, Inv, TypeOK, Deliberate, AtRememberedStep, OnRoute, ReferenceIsDetour, ClearLink
<1>7. CASE Reference
  BY <1>7 DEF Reference, Inv, TypeOK, Deliberate, AtRememberedStep, OnRoute, ReferenceIsDetour
<1>8. CASE Choose
  BY <1>8 DEF Choose, Inv, TypeOK, Deliberate, AtRememberedStep, OnRoute, ReferenceIsDetour
<1>9. QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next
THEOREM TopicKeepsPlace == ASSUME NEW i \in Details, Inv, Visit(i)
                           PROVE anchor' = anchor /\ route' = route /\ seen' \cap Guided = seen \cap Guided
  BY DEF Visit, Inv, OnRoute
THEOREM BackRestoresStop == Inv /\ Back => step' = anchor /\ seen' = seen /\ route' = route /\ away' = "here"
  BY DEF Inv, Back, AtRememberedStep
THEOREM BackFromReference == Inv /\ reference /\ Back => step' = anchor /\ seen' = bookmarked /\ route' = route /\ alternate' = savedInput
  BY BackRestoresStop DEF Inv, ReferenceIsDetour, Back, ClearLink
THEOREM InputDoesNotNavigate == Choose => UNCHANGED <<step, anchor, route, seen, chosen>>
  BY DEF Choose
THEOREM AlwaysDeliberate == Spec => []Inv
  BY Start, Keep, PTL DEF Spec
====
