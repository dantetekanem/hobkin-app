---- MODULE ClaudeRoute ----
EXTENDS TLAPS
\* models: host/src/claude-code/route.ts
VARIABLES kind, enabled, tier, installed, result
\* words: Begin with no run selected.
Init == /\ kind = "upkeep" /\ enabled = FALSE /\ tier = FALSE
        /\ installed = FALSE /\ result = "pi"
\* words: A normal agent routes by its switch or tier, never upkeep.
Chosen(k,e,t) == k # "upkeep" /\ (e \/ t)
\* words: A selected but unavailable harness fails instead of falling back.
Outcome(k,e,t,i) == IF Chosen(k,e,t) THEN IF i THEN "claude" ELSE "failed" ELSE "pi"
\* code: host/src/claude-code/route.ts:203
\* words: Admit a run with a snapshot of its effective settings.
Route == /\ kind' \in {"work", "session", "routine", "upkeep"}
         /\ enabled' \in BOOLEAN /\ tier' \in BOOLEAN /\ installed' \in BOOLEAN
         /\ result' = Outcome(kind',enabled',tier',installed')
\* words: Upkeep remains on Pi regardless of selection.
UpkeepSafe == kind = "upkeep" => result = "pi"
\* words: A selected unavailable Claude run fails.
MissingSafe == Chosen(kind,enabled,tier) /\ ~installed => result = "failed"
\* words: A normal run without either selection stays on Pi.
UnselectedSafe == ~Chosen(kind,enabled,tier) => result = "pi"
THEOREM InitialSafety == Init => UpkeepSafe /\ MissingSafe /\ UnselectedSafe
BY SMT DEF Init, UpkeepSafe, MissingSafe, UnselectedSafe, Chosen
THEOREM RouteSafety == Route => UpkeepSafe' /\ MissingSafe' /\ UnselectedSafe'
BY SMT DEF Route, Outcome, Chosen, UpkeepSafe, MissingSafe, UnselectedSafe
====
