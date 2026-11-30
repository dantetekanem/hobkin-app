---- MODULE ComposerTips ----
\* models: proposed composer teaching protocol (082-tips); not a model extracted from the UI.
\* words: An opening snapshot or fresh observation buys one decision, not a place in a queue.
\* Two lessons stand for two catalog-owned effects; status/count/routine data is not a lesson.
\* A scope is a home/session generation, not a display name. Keys are semantic observation IDs
\* (unchanged by rerender, report reorder, nomination, or a change of caption). They are unique
\* within a generation. A producer must batch simultaneous evidence and retain those identities.
EXTENDS Naturals, TLAPS
CONSTANT LastScope, LastKey, None
Scopes == 1..LastScope
Keys == 1..LastKey
Lessons == {"world", "integrations"}
Raw == Lessons \cup {"routine"}
Tokens == Scopes \X Keys
Cards == [token : Tokens, lesson : Lessons]
Catalog(l) == IF l = "world" THEN "openWorld" ELSE "editableDraft"

VARIABLES scope, busy, eligible, learned, spent, card, effect, event
vars == <<scope, busy, eligible, learned, spent, card, effect, event>>
\* Ghost event provenance, never read by product decisions: two observation tags alternate
\* so even a buggy ignored fresh delivery remains checkable rather than looking like stuttering.
\* eligible: current corroborating context; learned: independently demonstrated judgment.
\* spent records the entire batch even if busy, reading, or every candidate lost. No queue.
\* effect is the last effect requested by a tip, not the app's current screen or editor value.
TypeOK == /\ scope \in Scopes /\ busy \in BOOLEAN
          /\ eligible \subseteq Lessons /\ learned \subseteq Lessons /\ spent \subseteq Keys
          /\ event \in {"other", "observe0", "observe1", "use", "choose"}
          /\ card \in Cards \cup {None}
          /\ effect \in {None, "openWorld", "editableDraft", "send", "startWork"}
Init == /\ scope = 1 /\ busy = FALSE /\ eligible = Lessons /\ learned = {}
        /\ spent = {} /\ card = None /\ effect = None /\ event = "other"

\* A source can suggest any ID, including a routine or an untrusted value. Only IDs in the
\* evidence batch intersected with current eligibility can win. Otherwise use catalog order.
Pool(raw) == ((raw \intersect Lessons) \intersect eligible) \ learned
Winner(pool, nomination) == IF nomination \in pool THEN nomination
                            ELSE IF "world" \in pool THEN "world" ELSE "integrations"
Fresh(s,k) == s = scope /\ k \notin spent
Observe(s,k,raw,nomination) ==
  LET pool == Pool(raw) IN
  /\ event' = IF event = "observe0" THEN "observe1" ELSE "observe0"
  /\ spent' = IF Fresh(s,k) THEN spent \cup {k} ELSE spent
  /\ card' = IF Fresh(s,k) /\ ~busy /\ card = None /\ pool # {}
             THEN [token |-> <<s,k>>, lesson |-> Winner(pool, nomination)] ELSE card
  /\ UNCHANGED <<scope, busy, eligible, learned, effect>>

\* Typing, another composer status or leaving the teaching surface preempts reading.
Attention == /\ event' = "other" /\ busy' = ~busy /\ card' = IF busy' THEN None ELSE card
             /\ UNCHANGED <<scope, eligible, learned, spent, effect>>
\* Context changes without a new occurrence never redisplay an old lesson. Losing the
\* prerequisite or demonstrating the judgment elsewhere ends even the current presentation.
Context(next) == /\ event' = "other" /\ eligible' = next
                 /\ card' = IF card = None THEN None ELSE IF card.lesson \in next THEN card ELSE None
                 /\ UNCHANGED <<scope, busy, learned, spent, effect>>
IndependentUse(l) == /\ event' = "use" /\ learned' = learned \cup {l}
                     /\ card' = IF card = None THEN None ELSE IF card.lesson = l THEN None ELSE card
                     /\ UNCHANGED <<scope, busy, eligible, spent, effect>>
SwitchHome == /\ event' = "other" /\ scope < LastScope /\ scope' = scope + 1
              /\ card' = None /\ spent' = {} /\ effect' = None
              /\ learned' \in SUBSET Lessons /\ eligible' \in SUBSET Lessons /\ busy' = FALSE
\* SwitchHome loads the next home's independent evidence. It is not derived from tip history.

Matches(t) == IF card = None THEN FALSE ELSE card.token = t
\* Delivery of the 30s deadline; no clock ticks and no restart on focus/hover. An arbitrary
\* token deliberately overapproximates late, duplicate and already cancelled callbacks.
Deadline(t) == /\ event' = "other" /\ card' = IF Matches(t) THEN None ELSE card
               /\ UNCHANGED <<scope, busy, eligible, learned, spent, effect>>
\* Activation (keyboard or pointer) is a user event. Delayed activation is checked again at
\* commit. Navigation changes no work state; an editable draft does not mean Submit.
Choose(t) == /\ event' = "choose" /\ effect' = IF Matches(t) THEN Catalog(card.lesson) ELSE effect
             /\ card' = IF Matches(t) THEN None ELSE card
             /\ UNCHANGED <<scope, busy, eligible, learned, spent>>

Next == \/ \E s \in Scopes, k \in Keys, raw \in SUBSET Raw, n \in Raw \cup {"unknown"} : Observe(s,k,raw,n)
        \/ Attention \/ SwitchHome
        \/ \E next \in SUBSET Lessons : Context(next)
        \/ \E l \in Lessons : IndependentUse(l)
        \/ \E t \in Tokens : Deadline(t) \/ Choose(t)
\* Only the timer is weakly fair. No assumption that the user clicks, learns, becomes quiet,
\* changes home, or receives another opportunity. 30s of wall time is a platform obligation.
CurrentDeadline == /\ card # None /\ Deadline(card.token)
Spec == Init /\ [][Next]_vars /\ WF_vars(CurrentDeadline)

LiveCardValid == IF card = None THEN TRUE ELSE
                 /\ ~busy /\ card.token[1] = scope /\ card.token[2] \in spent
                 /\ card.lesson \in eligible \ learned
LocalEffectsOnly == effect \in {None, "openWorld", "editableDraft"}
\* Visible identity changes require a fresh decision: time, idle, eligibility, or an earlier
\* click alone cannot rotate a tip or drain a backlog. A tip being read is never replaced.
NoRotation == [][(card' # None /\ card' # card) =>
                  (card = None /\ scope' = scope /\ card'.token[2] \in spent' \ spent)]_vars
\* Drop even useful signals received while busy/reading; check source and winner at admission.
Admission == [][\A s \in Scopes, k \in Keys, raw \in SUBSET Raw, n \in Raw \cup {"unknown"} :
               Observe(s,k,raw,n) =>
               /\ (Fresh(s,k) => k \in spent')
               /\ ((busy \/ card # None \/ ~Fresh(s,k)) => card' = card)
               /\ ((card' # card) => (card'.lesson \in raw \intersect Lessons /\
                                      (n \in Pool(raw) => card'.lesson = n)))]_vars
\* Even when the new home displays the same lesson with the same local key, yesterday's
\* callback cannot close it or perform its action. This check quantifies over actual handlers.
StaleCallbacksIgnored == [][\A t \in Tokens :
    ((IF card = None THEN TRUE ELSE t # card.token) /\ (Deadline(t) \/ Choose(t))) =>
    UNCHANGED <<card, effect>>]_vars
DecisionsNotRewound == [][scope' = scope => spent \subseteq spent']_vars
OnlyChosenEffect == [][(effect' # effect /\ effect' # None) =>
                        IF card = None THEN FALSE ELSE Choose(card.token) /\ effect' = Catalog(card.lesson)]_vars
IndependentEvidenceOnly == [][scope' = scope =>
     /\ learned \subseteq learned'
     /\ (\A l \in learned' \ learned : IndependentUse(l))]_vars
\* An eligible quiet opportunity is admitted immediately, rather than solving safety by never
\* displaying anything. Once visible, even a tip the user ignores eventually disappears.
QuietAdmission == [][\A s \in Scopes, k \in Keys, raw \in SUBSET Raw, n \in Raw \cup {"unknown"} :
                    (Fresh(s,k) /\ ~busy /\ card = None /\ Pool(raw) # {} /\ Observe(s,k,raw,n))
                    => card' # None]_vars
ReadingEnds == (card # None) ~> (card = None)

\* words: An observation received while busy cannot change the visible card.
THEOREM BusyObservation ==
  \A s,k,raw,n : busy /\ Observe(s,k,raw,n) => card' = card
BY DEF Observe

\* words: A deadline with the wrong presentation token cannot dismiss the card.
THEOREM StaleDeadline ==
  \A t : ~Matches(t) /\ Deadline(t) => card' = card
BY DEF Deadline

\* words: Becoming busy removes the card immediately.
THEOREM BusyAttention == Attention /\ busy' => card' = None
BY DEF Attention

\* words: Fresh observations are consumed regardless of attention or eligibility.
THEOREM FreshSpent ==
  \A s,k,raw,n : Fresh(s,k) /\ Observe(s,k,raw,n) => k \in spent'
BY DEF Fresh, Observe

\* words: A quiet eligible observation can display a card without a backlog.
THEOREM FreshQuietCard ==
  \A s,k,raw,n : Fresh(s,k) /\ ~busy /\ card = None /\ Pool(raw) # {} /\ Observe(s,k,raw,n)
    => card' = [token |-> <<s,k>>, lesson |-> Winner(Pool(raw),n)]
BY DEF Observe

\* words: Changing context without a fresh observation cannot introduce a card.
THEOREM ContextNeverIntroduces ==
  \A next : Context(next) => card' = None \/ card' = card
BY DEF Context

\* words: A new visible card must come from a previously unspent observation.
THEOREM NoRotationStep ==
  [Next]_vars /\ card' # None /\ card' # card =>
    card = None /\ scope' = scope /\ card'.token[2] \in spent' \ spent
BY DEF Next, Observe, Fresh, Attention, SwitchHome, Context, IndependentUse,
       Deadline, Choose, Matches, vars

\* words: Within one home generation, a spent observation cannot become fresh again.
THEOREM SpentMonotonicStep ==
  TypeOK /\ [Next]_vars /\ scope' = scope => spent \subseteq spent'
BY DEF TypeOK, Scopes, Next, Observe, Attention, SwitchHome, Context, IndependentUse,
       Deadline, Choose, vars

\* words: The step rule prevents rotation for the entire modeled presentation history.
THEOREM NoRotationHistory == Spec => NoRotation
BY NoRotationStep, PTL DEF Spec, NoRotation

\* words: In typed histories, consumed observations cannot become fresh again in the same home generation.
THEOREM SpentHistory == Spec /\ []TypeOK => DecisionsNotRewound
BY SpentMonotonicStep, PTL DEF Spec, DecisionsNotRewound

\* words: Within a typed home generation, only an independent-use event can add learned evidence.
THEOREM IndependentEvidenceStep ==
  TypeOK /\ [Next]_vars /\ scope' = scope =>
    /\ learned \subseteq learned'
    /\ (\A l \in learned' \ learned : IndependentUse(l))
BY DEF TypeOK, Scopes, Next, Observe, Attention, SwitchHome, Context,
       IndependentUse, Deadline, Choose, vars

\* words: Exposure and expiry alone cannot establish independent learning anywhere in a typed history.
THEOREM IndependentEvidenceHistory == Spec /\ []TypeOK => IndependentEvidenceOnly
BY IndependentEvidenceStep, PTL DEF Spec, IndependentEvidenceOnly

\* words: A new scope begins with typed state when the configured scope bound is positive.
THEOREM TypedInit == LastScope \in Nat /\ LastScope >= 1 /\ Init => TypeOK
BY DEF Init, TypeOK, Scopes

\* words: A new composer starts without a visible card.
THEOREM LiveCardInit == Init => LiveCardValid
BY DEF Init, LiveCardValid

\* words: A context change cannot leave a card visible with lost eligibility.
THEOREM ContextPreservesLiveCard ==
  \A next : LiveCardValid /\ Context(next) => LiveCardValid'
BY DEF Context, LiveCardValid

\* words: Attention changes and home switches preserve valid visible cards or remove them.
THEOREM AttentionPreservesLiveCard ==
  LiveCardValid /\ (Attention \/ SwitchHome) => LiveCardValid'
BY DEF Attention, SwitchHome, LiveCardValid

\* words: A deadline either removes its card or leaves a valid card unchanged.
THEOREM DeadlinePreservesLiveCard ==
  \A t : LiveCardValid /\ Deadline(t) => LiveCardValid'
BY DEF Deadline, LiveCardValid

\* words: The catalog's tie breaker selects only from the nonempty evidence pool.
THEOREM WinnerInPool ==
  \A pool,n : pool \subseteq Lessons /\ pool # {} => Winner(pool,n) \in pool
BY DEF Lessons, Winner

\* words: A nonempty evidence pool selects an eligible, unlearned lesson.
THEOREM EligibleWinner ==
  \A raw,n : Pool(raw) # {} => Winner(Pool(raw),n) \in eligible \ learned
BY WinnerInPool DEF Pool

\* words: An independent-use event preserves any visible card only if it teaches a different lesson.
THEOREM IndependentUsePreservesLiveCard ==
  \A l : LiveCardValid /\ IndependentUse(l) => LiveCardValid'
BY DEF IndependentUse, LiveCardValid

\* words: Observing evidence preserves the validity of a displayed card.
THEOREM ObservationPreservesLiveCard ==
  \A s,k,raw,n : LiveCardValid /\ Observe(s,k,raw,n) => LiveCardValid'
BY EligibleWinner DEF Observe, Fresh, LiveCardValid

\* words: Dismissing a card at the person's request cannot invalidate a remaining card.
THEOREM DismissalPreservesLiveCard ==
  \A t : LiveCardValid /\ Choose(t) => LiveCardValid'
BY DEF Choose, LiveCardValid

\* words: Every modeled transition preserves valid presentation.
THEOREM LiveCardStep == LiveCardValid /\ [Next]_vars => LiveCardValid'
BY ObservationPreservesLiveCard, ContextPreservesLiveCard, AttentionPreservesLiveCard,
   DeadlinePreservesLiveCard, IndependentUsePreservesLiveCard, DismissalPreservesLiveCard
   DEF Next, vars, LiveCardValid

\* words: Every displayed card in a modeled history is valid.
THEOREM LiveCardHistory == Spec => []LiveCardValid
BY LiveCardInit, LiveCardStep, PTL DEF Spec

\* words: An observed winner has a catalog lesson.
THEOREM CatalogWinner == \A raw,n : Pool(raw) # {} => Winner(Pool(raw),n) \in Lessons
BY WinnerInPool DEF Pool

\* words: An observation preserves all state types.
THEOREM TypedObserve ==
  \A s \in Scopes, k \in Keys, raw \in SUBSET Raw, n \in Raw \cup {"unknown"} :
    TypeOK /\ Observe(s,k,raw,n) => TypeOK'
BY CatalogWinner DEF TypeOK, Observe, Cards, Tokens

\* words: Attention changes preserve all state types.
THEOREM TypedAttention == TypeOK /\ Attention => TypeOK'
BY DEF TypeOK, Attention

\* words: A switch advances a naturally bounded scope and resets local state.
THEOREM TypedSwitch == LastScope \in Nat /\ TypeOK /\ SwitchHome => TypeOK'
BY DEF TypeOK, SwitchHome, Scopes

\* words: Context and independent-use updates preserve all state types.
THEOREM TypedContext == \A next \in SUBSET Lessons : TypeOK /\ Context(next) => TypeOK'
BY DEF TypeOK, Context
THEOREM TypedIndependent == \A l \in Lessons : TypeOK /\ IndependentUse(l) => TypeOK'
BY DEF TypeOK, IndependentUse

\* words: Deadline callbacks preserve state types.
THEOREM TypedDeadline == \A t \in Tokens : TypeOK /\ Deadline(t) => TypeOK'
BY DEF TypeOK, Deadline

\* words: A dismissal retains the typed presentation and catalog effect fields.
THEOREM TypedDismissal == \A t \in Tokens : TypeOK /\ Choose(t) => TypeOK'
BY DEF TypeOK, Choose, Catalog

\* words: Natural scope bounds and typed state are sufficient for type preservation on each step.
THEOREM TypedStep == LastScope \in Nat /\ TypeOK /\ [Next]_vars => TypeOK'
BY TypedObserve, TypedAttention, TypedSwitch, TypedContext, TypedIndependent, TypedDeadline,
   TypedDismissal DEF Next, vars, TypeOK

\* words: The entire history stays typed for positive natural scope bounds.
THEOREM TypedHistory == [](LastScope \in Nat /\ LastScope >= 1) /\ Spec => []TypeOK
BY TypedInit, TypedStep, PTL DEF Spec

\* words: The type induction discharges the history rules' typed-state assumption.
THEOREM TypedHistoryRules ==
  [](LastScope \in Nat /\ LastScope >= 1) /\ Spec =>
    DecisionsNotRewound /\ IndependentEvidenceOnly
BY TypedHistory, SpentHistory, IndependentEvidenceHistory

\* words: A fresh observation's candidate must belong to its evidence and to the catalog.
THEOREM CandidateInEvidence ==
  \A raw,n : Pool(raw) # {} => Winner(Pool(raw),n) \in raw \intersect Lessons
BY WinnerInPool DEF Pool

\* words: A nomination changes the tie-break only when it is itself evidenced.
THEOREM NominationInPool == \A raw,n : n \in Pool(raw) => Winner(Pool(raw),n) = n
BY DEF Winner

\* words: Observations satisfy the batch consumption, attention and evidence rules.
THEOREM AdmissionStep ==
  \A s \in Scopes, k \in Keys, raw \in SUBSET Raw, n \in Raw \cup {"unknown"} :
    Observe(s,k,raw,n) =>
      /\ (Fresh(s,k) => k \in spent')
      /\ ((busy \/ card # None \/ ~Fresh(s,k)) => card' = card)
      /\ ((card' # card) => (card'.lesson \in raw \intersect Lessons /\
                             (n \in Pool(raw) => card'.lesson = n)))
BY FreshSpent, CandidateInEvidence, NominationInPool DEF Observe

\* words: Every observation in a modeled history satisfies the admission rule.
THEOREM AdmissionHistory == Spec => Admission
BY AdmissionStep, PTL DEF Spec, Admission

\* words: A quiet fresh opportunity with evidence actually admits a card.
THEOREM QuietAdmissionStep ==
  None \notin Cards =>
    \A s \in Scopes, k \in Keys, raw \in SUBSET Raw, n \in Raw \cup {"unknown"} :
      Fresh(s,k) /\ ~busy /\ card = None /\ Pool(raw) # {} /\ Observe(s,k,raw,n)
        => card' # None
BY CatalogWinner DEF Observe, Cards, Tokens

\* words: Quiet admission holds through histories when the empty sentinel cannot be a card.
THEOREM QuietAdmissionHistory == [](None \notin Cards) /\ Spec => QuietAdmission
BY QuietAdmissionStep, PTL DEF Spec, QuietAdmission

\* words: Stale callbacks cannot change the current presentation or request a new effect.
THEOREM StaleCallbacksStep ==
  \A t \in Tokens :
    ((IF card = None THEN TRUE ELSE t # card.token) /\ (Deadline(t) \/ Choose(t)))
      => UNCHANGED <<card,effect>>
BY DEF Deadline, Choose, Matches

\* words: The stale-callback guard holds throughout every modeled history.
THEOREM StaleCallbacksHistory == Spec => StaleCallbacksIgnored
BY StaleCallbacksStep, PTL DEF Spec, StaleCallbacksIgnored

\* words: The model starts without a requested effect.
THEOREM LocalEffectsInit == Init => LocalEffectsOnly
BY DEF Init, LocalEffectsOnly

\* words: The modeled effect field can never become a send or start-work request.
THEOREM LocalEffectsStep == LocalEffectsOnly /\ [Next]_vars => LocalEffectsOnly'
BY DEF Next, Observe, Attention, SwitchHome, Context, IndependentUse, Deadline, Choose,
       Catalog, LocalEffectsOnly, vars

\* words: Effect restrictions hold throughout modeled histories, not just at initialization.
THEOREM LocalEffectsHistory == Spec => []LocalEffectsOnly
BY LocalEffectsInit, LocalEffectsStep, PTL DEF Spec

\* words: A new nonempty effect requires the currently displayed card's choice.
THEOREM OnlyChosenEffectStep ==
  [Next]_vars /\ effect' # effect /\ effect' # None =>
    IF card = None THEN FALSE ELSE Choose(card.token) /\ effect' = Catalog(card.lesson)
BY DEF Next, Observe, Attention, SwitchHome, Context, IndependentUse, Deadline, Choose,
       Matches, vars

\* words: The model's effect restriction follows on every step of its history.
THEOREM OnlyChosenEffectHistory == Spec => OnlyChosenEffect
BY OnlyChosenEffectStep, PTL DEF Spec, OnlyChosenEffect
====
