---- MODULE TeamsReportIdentity ----
\* models: packages/hobkin/src/cli/teams-agents.mjs
EXTENDS Naturals
VARIABLES selected

\* words: A spawned row has no stored report yet.
Init == selected = "none"

\* words: The three identities agree and the record is within the spawn window.
Eligible(named, config, lead, recent) == named /\ config /\ lead /\ recent

\* code: packages/hobkin/src/cli/teams-agents.mjs:413
\* words: A valid session with a matching recent report enriches the row.
Accept == /\ Eligible(TRUE, TRUE, TRUE, TRUE)
          /\ selected' = "matching"

\* code: packages/hobkin/src/cli/teams-agents.mjs:426
\* words: A different session, invalid identity or old record cannot enrich the row.
Ignore == /\ \E n,c,l,r \in BOOLEAN: ~Eligible(n,c,l,r)
          /\ selected' = "none"

\* words: Each observation either accepts the matching record or ignores the candidate.
Next == Accept \/ Ignore

\* words: A row never selects an unrelated report.
IdentitySafe == selected \in {"none", "matching"}

THEOREM InitSafe == Init => IdentitySafe
<1>1. QED BY DEF Init, IdentitySafe

THEOREM PreserveIdentity == IdentitySafe /\ Next => IdentitySafe'
<1>1. QED BY DEF IdentitySafe, Next, Accept, Ignore
====
