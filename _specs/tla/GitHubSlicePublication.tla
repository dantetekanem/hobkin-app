---- MODULE GitHubSlicePublication ----
EXTENDS TLAPS
\* models: host/src/state-sync.ts, ui/src/lib/host/state.ts
VARIABLES source, held, sent, reset
Values == {"first", "second", "absent"}

\* words: An initial full snapshot sends and holds the first observation.
Init == /\ source = "first" /\ held = source /\ sent = source /\ reset = TRUE

\* code: host/src/state-sync.ts:372
\* words: When a present observation changes, send its whole value; an equal observation sends nothing.
Update == /\ source' \in {"first", "second"}
          /\ sent' = IF source' = source THEN "none" ELSE source'
          /\ held' = IF sent' = "none" THEN held ELSE sent'
          /\ reset' = FALSE

\* code: ui/src/lib/host/state.ts:105
\* words: A reset sends the current observation if present, and clears the window's old value otherwise.
Reset == /\ source' \in Values /\ sent' = IF source' = "absent" THEN "none" ELSE source'
         /\ held' = source' /\ reset' = TRUE

Next == Update \/ Reset

\* words: After each delivery the held slice agrees with the source, including absence after a reset.
Inv == /\ source \in Values /\ held = source
       /\ sent \in {"first", "second", "none"}
       /\ (sent # "none" => sent = source)
       /\ (reset /\ source # "absent" => sent = source)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Values

THEOREM Preservation == Inv /\ Next => Inv'
<1>1. Inv /\ Update => Inv' BY SMT DEF Inv, Update, Values
<1>2. Inv /\ Reset => Inv' BY SMT DEF Inv, Reset, Values
<1> QED BY <1>1, <1>2 DEF Next

THEOREM EqualUpdate == Update /\ source' = source => sent' = "none"
BY SMT DEF Update
====
