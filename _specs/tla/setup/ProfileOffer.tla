---- MODULE ProfileOffer ----
\* models: ui/src/features/signin/connect.ts, ui/src/features/signin/first-models.ts, ui/src/features/onboarding/welcome.ts, ui/src/features/chat/Composer.tsx, shared/tiers/profiles.ts
\* words: One account becoming usable offers a comparison in chat. No snapshot, refresh or stale click writes a draft.
EXTENDS TLAPS
VARIABLES seen, usable, offer, current, draft, copied, routing
vars == <<seen, usable, offer, current, draft, copied, routing>>

\* words: The first observation establishes a baseline. An existing draft may be occupied.
Init == /\ seen = FALSE /\ usable = FALSE /\ offer = FALSE
        /\ current = FALSE /\ draft \in {"empty","busy"} /\ copied = FALSE /\ routing = "unknown"

\* words: A new usable route includes a new key or the first model on an already connected account.
\* code: ui/src/features/signin/connect.ts:64
Observe == /\ seen' = TRUE /\ usable' \in BOOLEAN
           /\ IF ~usable /\ usable' /\ seen
              THEN /\ offer' = TRUE /\ current' = TRUE /\ copied' = FALSE
              ELSE /\ offer' = (offer /\ usable') /\ current' = (current /\ usable') /\ copied' = copied
           /\ IF usable' = usable THEN UNCHANGED routing ELSE routing' = "unknown"
           /\ UNCHANGED draft
\* words: An explicit sign-in (including a confirmed catalog retry) or change of route can renew an account. Not a refresh or a repair.
\* code: ui/src/features/signin/connect.ts:71
Reconnect == /\ seen /\ usable /\ offer' = TRUE /\ current' = TRUE /\ copied' = FALSE
             /\ routing' = "unknown" /\ UNCHANGED <<seen, usable, draft>>
\* words: A new home or socket starts at an unannounced baseline.
\* code: ui/src/features/signin/first-models.ts:23
Reset == /\ seen' = FALSE /\ usable' = FALSE /\ offer' = FALSE /\ current' = FALSE
         /\ routing' = "unknown" /\ UNCHANGED <<draft, copied>>
\* words: A subsequent user message or a dismissal retires the offer for this connection.
\* code: ui/src/features/onboarding/welcome.ts:32
Retire == /\ current /\ current' = FALSE /\ offer' = FALSE
          /\ UNCHANGED <<seen, usable, draft, copied, routing>>
\* words: Text, an attachment, a reply or a busy turn temporarily blocks a suggestion.
\* code: ui/src/features/chat/Composer.tsx:141
Edit == /\ draft' \in {"empty","busy"}
        /\ UNCHANGED <<seen, usable, offer, current, copied, routing>>
\* words: Only the button still on screen can copy into an empty draft, never send.
\* code: ui/src/features/chat/Composer.tsx:166
Take == /\ current /\ offer /\ draft = "empty" /\ routing # "editor"
        /\ copied' = TRUE /\ draft' = "question" /\ offer' = FALSE
        /\ UNCHANGED <<seen, usable, current, routing>>

\* words: Only a current capability snapshot with no saved team permits the extra shortcut.
\* code: shared/tiers/profiles.ts:101
Read == /\ current /\ usable /\ routing' \in {"unsupported", "available", "active", "tiers"}
        /\ UNCHANGED <<seen, usable, offer, current, draft, copied>>
\* words: Preview does not use up the question, send it, or write settings. The editor is covered by FirstVisit.
\* code: ui/src/features/chat/Composer.tsx:161
Configure == /\ current /\ offer /\ draft = "empty" /\ routing = "available"
             /\ routing' = "editor" /\ UNCHANGED <<seen, usable, offer, current, draft, copied>>
Next == Observe \/ Reconnect \/ Reset \/ Retire \/ Edit \/ Take \/ Read \/ Configure
Spec == Init /\ [][Next]_vars
\* words: The account and chat are current when an unconsumed offer is available.
Safe == /\ (offer => (seen /\ usable /\ current /\ ~copied))
        /\ (current => (seen /\ usable))
        /\ (usable => seen)
        /\ (routing # "unknown" => usable)
THEOREM Initially == Init => Safe
BY SMT DEF Init, Safe
THEOREM Step == Safe /\ [Next]_vars => Safe'
BY SMT DEF Safe, Next, Observe, Reconnect, Reset, Retire, Edit, Take, Read, Configure, vars
THEOREM Preserved == Spec => []Safe
BY Initially, Step, PTL DEF Spec
THEOREM Quiet == Observe /\ (~seen \/ usable = usable') => (~offer => ~offer')
BY SMT DEF Observe
THEOREM CopyOnce == Safe /\ Take => (current /\ usable /\ ~copied /\ draft = "empty" /\ ~offer')
BY SMT DEF Safe, Take
THEOREM Renewed == Reconnect => (offer' /\ current' /\ ~copied')
BY SMT DEF Reconnect
THEOREM NeverReplace == (Observe \/ Reconnect \/ Reset \/ Retire \/ Read \/ Configure) => UNCHANGED draft
BY SMT DEF Observe, Reconnect, Reset, Retire, Read, Configure
THEOREM CurrentOnly == Safe /\ Configure => (usable /\ current /\ ~copied /\ routing = "available" /\ UNCHANGED offer)
BY SMT DEF Safe, Configure
====
