---- MODULE WorkQuestionDone ----
\* models: packages/hobkin/src/cli/decisions.mjs, packages/hobkin/src/cli/action-item-tool.mjs
\* words: A project Done request settles only named, visible Work questions. It never chooses an action.
EXTENDS TLAPS
CONSTANTS Cards, Project, Hidden
VARIABLES requested, done, rejected, dispatched
vars == <<requested, done, rejected, dispatched>>
Eligible == (Cards \cap Project) \ Hidden

\* One request, any subset of known cards. Cards outside Project include other kinds.
\* Model the synchronous validation and successful append, not a torn filesystem write.
Init == /\ requested \in SUBSET Cards
        /\ done = {} /\ rejected = FALSE /\ dispatched = FALSE

\* words: Reject the whole selection if even one ID is unavailable or already handled.
\* code: packages/hobkin/src/cli/decisions.mjs:400
Refuse == /\ requested = {} \/ ~(requested \subseteq (Eligible \ done))
          /\ rejected' = TRUE
          /\ UNCHANGED <<requested, done, dispatched>>

\* words: Record Done once for each requested ID without calling the answer handler.
\* code: packages/hobkin/src/cli/decisions.mjs:405
Settle == /\ requested # {} /\ requested \subseteq (Eligible \ done)
          /\ done' = requested
          /\ UNCHANGED <<requested, rejected, dispatched>>

Next == Refuse \/ Settle
Spec == Init /\ [][Next]_vars
Inv == /\ requested \subseteq Cards /\ rejected \in BOOLEAN /\ dispatched = FALSE
       /\ done \subseteq Eligible /\ done \in {{}, requested}

LEMMA Base == Init => Inv
  BY SMT DEF Init, Inv, Eligible

LEMMA Step == Inv /\ [Next]_vars => Inv'
<1>1. Inv /\ Refuse => Inv' BY SMT DEF Inv, Refuse
<1>2. Inv /\ Settle => Inv' BY SMT DEF Inv, Settle
<1>3. Inv /\ UNCHANGED vars => Inv' BY DEF Inv, vars
<1>4. QED BY <1>1, <1>2, <1>3 DEF Next

THEOREM Safety == Spec => []Inv
  BY Base, Step, PTL DEF Spec
====
