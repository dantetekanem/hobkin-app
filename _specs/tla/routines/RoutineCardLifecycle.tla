---- MODULE RoutineCardLifecycle ----
\* models: packages/hobkin/src/cli/decisions.mjs, packages/hobkin/src/cli/learning/lessons.mjs, packages/hobkin/src/cli/learning/learner.mjs, packages/hobkin/src/cli/learning/store.mjs
\* words: Retire old offers without answering them. Only a real finding can open a suggestion; recheck queued Chat notices against the latest choice.
EXTENDS TLAPS

\* One folded decision log, plus one unchanged suggestion key across refreshes.
\* A materially different finding is a different instance. No and Keep are final
\* refusals; only a learning suggestion offers a timed reminder.
CONSTANTS Obsolete, Genuine
ASSUME Separate == Obsolete \cap Genuine = {}
VARIABLES pending, retired, finding, choice, offered, draft, delivered
vars == <<pending, retired, finding, choice, offered, draft, delivered>>
Signals == {"quiet", "unread", "failure"}
Final == {"no", "keep"}
Init ==
  /\ pending = Obsolete \cup Genuine /\ retired = {}
  /\ finding = "quiet" /\ choice = "none" /\ offered = FALSE
  /\ draft \in {"none", "legacy"} /\ delivered = "none"

\* code: packages/hobkin/src/cli/decisions.mjs:159
ReadOpen ==
  /\ retired' = retired \cup (pending \cap Obsolete)
  /\ pending' = pending \ Obsolete
  /\ UNCHANGED <<finding, choice, offered, draft, delivered>>

\* code: packages/hobkin/src/cli/learning/lessons.mjs:159
Observe ==
  /\ finding' \in Signals
  /\ UNCHANGED <<pending, retired, choice, offered, draft, delivered>>

\* code: packages/hobkin/src/cli/learning/learner.mjs:141
Offer ==
  /\ finding = "failure" /\ choice = "none" /\ ~offered
  /\ offered' = TRUE
  /\ UNCHANGED <<pending, retired, finding, choice, draft, delivered>>

\* code: packages/hobkin/src/cli/learning/learner.mjs:163
Prepare ==
  /\ offered /\ draft = "none" /\ delivered = "none"
  /\ draft' = "suggestion"
  /\ UNCHANGED <<pending, retired, finding, choice, offered, delivered>>

\* code: packages/hobkin/src/cli/learning/store.mjs:95
Choose ==
  /\ offered /\ choice' \in Final \cup {"later"}
  /\ offered' = FALSE
  /\ UNCHANGED <<pending, retired, finding, draft, delivered>>

\* code: packages/hobkin/src/cli/learning/learner.mjs:130
ReminderDue ==
  /\ choice = "later" /\ choice' = "none" /\ delivered' = "none"
  /\ UNCHANGED <<pending, retired, finding, offered, draft>>

\* delivered records the last historical post, not a live card. A prepared
\* notice may outlive the proposal; delivery is the synchronous lookup in takePost.
\* code: packages/hobkin/src/cli/learning/learner.mjs:171
Dispatch ==
  /\ draft # "none"
  /\ delivered' = IF draft = "suggestion" /\ offered THEN draft ELSE delivered
  /\ draft' = "none"
  /\ UNCHANGED <<pending, retired, finding, choice, offered>>

Next == ReadOpen \/ Observe \/ Offer \/ Prepare \/ Choose \/ ReminderDue \/ Dispatch
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ pending \subseteq (Obsolete \cup Genuine) /\ retired \subseteq Obsolete
  /\ finding \in Signals /\ choice \in Final \cup {"none", "later"}
  /\ offered \in BOOLEAN /\ draft \in {"none", "legacy", "suggestion"}
  /\ delivered \in {"none", "legacy", "suggestion"}
PreserveLog == /\ pending = (Obsolete \cup Genuine) \ retired
               /\ retired \in {{}, Obsolete}
NoRepeat == /\ (offered => choice = "none") /\ delivered # "legacy"
Inv == TypeOK /\ PreserveLog /\ NoRepeat

\* Transition rules also cover reading the same history twice and a refusal
\* between preparing a post and taking it. A historical notice need not vanish.
OnlyRetireOnce == [][retired = Obsolete => retired' = retired]_vars
AnswerSticks == [][(choice \in Final) => choice' = choice]_vars
RealFinding == [][(~offered /\ offered') => finding = "failure"]_vars
StillWanted == [][(delivered # "suggestion" /\ delivered' = "suggestion") => offered]_vars

LEMMA Base == Init => Inv
  BY DEF Init, Inv, TypeOK, PreserveLog, NoRepeat, Signals, Final
LEMMA Step == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE ReadOpen
  BY <1>1, Separate DEF ReadOpen, Inv, TypeOK, PreserveLog, NoRepeat
<1>2. CASE Observe
  BY <1>2 DEF Observe, Inv, TypeOK, PreserveLog, NoRepeat
<1>3. CASE Offer
  BY <1>3 DEF Offer, Inv, TypeOK, PreserveLog, NoRepeat
<1>4. CASE Prepare
  BY <1>4 DEF Prepare, Inv, TypeOK, PreserveLog, NoRepeat
<1>5. CASE Choose
  BY <1>5 DEF Choose, Inv, TypeOK, PreserveLog, NoRepeat
<1>6. CASE ReminderDue
  BY <1>6 DEF ReminderDue, Inv, TypeOK, PreserveLog, NoRepeat
<1>7. CASE Dispatch
  BY <1>7 DEF Dispatch, Inv, TypeOK, PreserveLog, NoRepeat
<1>8. CASE UNCHANGED vars
  BY <1>8 DEF vars, Inv, TypeOK, PreserveLog, NoRepeat
<1>9. QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next

THEOREM Safety == Spec => []Inv
  BY Base, Step, PTL DEF Spec
====
