---- MODULE YoloRuleScope ----
EXTENDS TLAPS
\* models: packages/hobkin/src/cli/work/yolo-rules.mjs
VARIABLES global, own

\* words: Two chosen projects and one representative Boolean rule.
Projects == {"api", "web"}
Bits == {"on", "off"}
Values == Bits \cup {"same"}

\* words: A project inherits the global rule unless it has an override.
Effective(p) == IF own[p] = "same" THEN global ELSE own[p]

\* words: Tests must pass by default, with no project differences.
Init == /\ global = "on"
        /\ own = [p \in Projects |-> "same"]

\* code: packages/hobkin/src/cli/work/yolo-rules.mjs:187
\* words: Saving a global Boolean does not erase overrides.
SaveGlobal(v) == /\ v \in Bits
                 /\ global' = v
                 /\ UNCHANGED own

\* code: packages/hobkin/src/cli/work/yolo-rules.mjs:151
\* words: Saving or clearing one project's override changes only that project.
SaveProject(p, v) == /\ p \in Projects /\ v \in Values
                     /\ own' = [own EXCEPT ![p] = v]
                     /\ UNCHANGED global

\* code: packages/hobkin/src/cli/work/yolo-rules.mjs:157
\* words: A rejected write retains all settings.
Reject == UNCHANGED <<global, own>>

Next == (\E v \in Bits : SaveGlobal(v)) \/
        (\E p \in Projects, v \in Values : SaveProject(p, v)) \/ Reject

\* words: Stored and effective rules remain Boolean or inherit as appropriate.
TypeOK == /\ global \in Bits /\ own \in [Projects -> Values]
          /\ \A p \in Projects : Effective(p) \in Bits

THEOREM InitialType == Init => TypeOK
BY SMT DEF Init, TypeOK, Projects, Values, Bits, Effective

THEOREM PreserveType == TypeOK /\ Next => TypeOK'
BY SMT DEF TypeOK, Next, SaveGlobal, SaveProject, Reject, Projects, Values, Bits, Effective

THEOREM Isolation == \A p, q \in Projects : \A v \in Values :
  TypeOK /\ SaveProject(p, v) /\ p # q => Effective(q)' = Effective(q)
BY SMT DEF TypeOK, SaveProject, Projects, Values, Bits, Effective

THEOREM Inherit == \A p \in Projects :
  TypeOK /\ SaveProject(p, "same") => Effective(p)' = global
BY SMT DEF TypeOK, SaveProject, Projects, Values, Bits, Effective
====
