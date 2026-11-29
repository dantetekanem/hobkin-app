---- MODULE ProviderObservation ----
EXTENDS TLAPS
\* models: ui/src/features/signin/connect.ts, ui/src/features/signin/ConnectModels.tsx
CONSTANT Providers
VARIABLES mounted, connected, ready, news, readyNews

\* words: A page has not observed its first snapshot yet.
Init == /\ mounted = FALSE /\ connected = {} /\ ready = FALSE
        /\ news = {} /\ readyNews = FALSE

\* code: ui/src/features/signin/connect.ts:34
\* words: A snapshot reports new connections and rising readiness only after the first observation.
Observe(c, r) ==
    /\ c \in SUBSET Providers /\ r \in BOOLEAN
    /\ mounted' = TRUE /\ connected' = c /\ ready' = r
    /\ news' = IF mounted THEN c \ connected ELSE {}
    /\ readyNews' = (mounted /\ ~ready /\ r)

\* words: Every possible snapshot can be observed.
Next == \E c \in SUBSET Providers, r \in BOOLEAN : Observe(c, r)

\* words: Reported connections are currently connected and readiness news requires readiness.
Safe == /\ news \subseteq connected /\ (readyNews => ready)

THEOREM InitialSafe == Init => Safe
BY SMT DEF Init, Safe

THEOREM ObservationSafe == Next => Safe'
BY SMT DEF Next, Observe, Safe

\* words: The first snapshot and unchanged snapshots never announce news.
Quiet == (~mounted \/ (connected' = connected /\ ready' = ready)) =>
         (news' = {} /\ ~readyNews')
THEOREM QuietObservation == Next => Quiet
BY SMT DEF Next, Observe, Quiet
====
