---- MODULE WorkRefresh ----
\* models: packages/hobkin/src/cli/work/refresh.mjs, packages/hobkin/src/cli/work/merge-group.mjs, packages/hobkin/src/cli/work/reads.mjs
\* words: Refresh checks the offered revision and hands work back for review, even across an upgrade with a pending merge flag.
EXTENDS Naturals, TLAPS
\* One request, two observable revisions. 0 means no supplied pin. Local and PR observations
\* may disagree. No git lock extends into the worker; its result can be an entirely new head.
\* A separate merge confirmation and independently authorized policies are outside this action.
VARIABLES stage, claim, pin, remote, local, current, result, dispatch
vars == <<stage, claim, pin, remote, local, current, result, dispatch>>
Heads == {1, 2}
Init == /\ \/ /\ stage = "card" /\ claim = "none" /\ pin \in {0, 1}
           \/ /\ stage \in {"queued", "reported", "cancelled"} /\ claim = "legacy" /\ pin = 0
        /\ remote = 0 /\ local = 0 /\ current = TRUE /\ result = 0 /\ dispatch = "none"

\* code: packages/hobkin/src/cli/work/refresh.mjs:46
Observe == /\ stage = "card" /\ stage' = "checking" /\ remote' \in Heads
           /\ UNCHANGED <<claim, pin, local, current, result, dispatch>>
\* A late local read, and the second check of item identity and ownership.
\* code: packages/hobkin/src/cli/work/refresh.mjs:50
Recheck == /\ stage = "checking" /\ stage' = "checked" /\ local' \in Heads /\ current' \in BOOLEAN
           /\ UNCHANGED <<claim, pin, remote, result, dispatch>>
Matches == current /\ (pin = 0 \/ (pin = local /\ pin = remote))
\* code: packages/hobkin/src/cli/work/refresh.mjs:51
Refuse == /\ stage = "checked" /\ ~Matches /\ stage' = "refused"
          /\ UNCHANGED <<claim, pin, remote, local, current, result, dispatch>>
\* code: packages/hobkin/src/cli/work/refresh.mjs:63
Queue == /\ stage = "checked" /\ Matches /\ stage' = "queued" /\ claim' = "refresh"
         /\ dispatch' = "update" /\ UNCHANGED <<pin, remote, local, current, result>>
\* code: packages/hobkin/src/cli/work/refresh.mjs:57
HandOff == /\ stage = "checked" /\ Matches /\ stage' = "session" /\ claim' = "session"
           /\ dispatch' = "update" /\ UNCHANGED <<pin, remote, local, current, result>>
\* Session ownership expires on timeout or closure.
\* code: packages/hobkin/src/cli/work/refresh.mjs:81
Expire == /\ stage = "session" /\ stage' = "expired" /\ claim' = "none"
          /\ UNCHANGED <<pin, remote, local, current, result, dispatch>>
\* code: packages/hobkin/src/cli/work/refresh.mjs:87
Migrate == /\ stage = "queued" /\ claim = "legacy" /\ claim' = "refresh"
           /\ UNCHANGED <<stage, pin, remote, local, current, result, dispatch>>
\* The item may report before the run exits. Only a session releases ownership on report.
\* code: packages/hobkin/src/cli/work/commands.mjs:582
Report == /\ stage \in {"queued", "session"} /\ result' \in Heads
          /\ stage' = IF stage = "session" THEN "review" ELSE "reported"
          /\ claim' = IF stage = "session" THEN "none" ELSE claim
          /\ UNCHANGED <<pin, remote, local, current, dispatch>>
\* code: packages/hobkin/src/cli/work/director.mjs:1103
Cancel == /\ stage = "queued" /\ stage' = "cancelled"
          /\ UNCHANGED <<claim, pin, remote, local, current, result, dispatch>>
\* The first tick that no longer sees a running owner. A legacy flag is not an instruction.
\* code: packages/hobkin/src/cli/work/refresh.mjs:89
Release == /\ stage \in {"reported", "cancelled"} /\ claim' = "none"
           /\ stage' = IF stage = "reported" THEN "review" ELSE "retired"
           /\ UNCHANGED <<pin, remote, local, current, result, dispatch>>
Next == Observe \/ Recheck \/ Refuse \/ Queue \/ HandOff \/ Expire \/ Migrate \/ Report \/ Cancel \/ Release
Spec == Init /\ [][Next]_vars
TypeOK == /\ stage \in {"card", "checking", "checked", "refused", "queued", "session", "expired", "reported", "review", "cancelled", "retired"}
          /\ claim \in {"none", "legacy", "session", "refresh"} /\ pin \in {0, 1}
          /\ remote \in Heads \cup {0} /\ local \in Heads \cup {0} /\ result \in Heads \cup {0}
          /\ current \in BOOLEAN /\ dispatch \in {"none", "update", "merge"}
UpdateOnly == /\ dispatch # "merge" /\ (dispatch = "update" => Matches)
              /\ (claim = "legacy" => dispatch = "none")
Released == /\ (stage \in {"review", "expired", "retired", "refused"} => claim = "none")
            /\ (stage \in {"card", "checking", "checked"} => claim = "none" /\ dispatch = "none")
            /\ (result # 0 => stage \in {"reported", "review"})
Finished == stage \in {"review", "expired", "retired", "refused"}
StopsOnlyWhenFinished == (~ENABLED Next) => Finished
Inv == TypeOK /\ UpdateOnly /\ Released
LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, UpdateOnly, Matches, Released, Heads
LEMMA Step == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Next, Observe, Recheck, Refuse, Queue, HandOff, Expire, Migrate, Report, Cancel, Release,
             vars, Inv, TypeOK, UpdateOnly, Matches, Released, Heads
THEOREM RefreshSafety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
