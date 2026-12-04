---- MODULE GitHubSourceSelection ----
EXTENDS TLAPS
\* models: integrations/github/host.ts
VARIABLES injected, available, selected

\* words: An injected fixture takes precedence, otherwise use the available reader or the sample.
Source(i, a) == IF i THEN "fixture" ELSE IF a THEN "reader" ELSE "sample"

\* words: A host without a reader or an injected fixture shows the sample.
Init == /\ injected = FALSE /\ available = FALSE /\ selected = "sample"

\* code: integrations/github/host.ts:23
\* words: Observe a host configuration and its selected source.
Select == /\ injected' \in BOOLEAN /\ available' \in BOOLEAN
          /\ selected' = Source(injected', available')

\* words: Sample mode cannot select the actual reader without an available reader.
Inv == /\ injected \in BOOLEAN /\ available \in BOOLEAN
       /\ selected = Source(injected, available)
       /\ (~available => selected # "reader")

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Source

THEOREM Preservation == Inv /\ Select => Inv'
BY SMT DEF Inv, Select, Source
====
