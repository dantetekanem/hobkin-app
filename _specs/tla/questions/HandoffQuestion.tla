---- MODULE HandoffQuestion ----
\* models: packages/hobkin/src/cli/handoff-questions.mjs, packages/hobkin/src/cli/questions.mjs
\* words: One nonurgent handoff step, after source selection. Timer expiry is not permission.
EXTENDS Naturals, TLAPS

VARIABLES phase, clock, current, duplicate, published, occupied, shows
vars == <<phase, clock, current, duplicate, published, occupied, shows>>
facts == <<current, duplicate, published, occupied>>
Ready == current /\ ~duplicate /\ published /\ ~occupied
Pending == phase = "waiting"
Init == /\ Pending /\ clock = "first" /\ shows = 0
        /\ current = TRUE /\ duplicate = FALSE
        /\ published = FALSE /\ occupied = FALSE

\* Only observations before presentation matter. A different source's activity stutters.
\* code: packages/hobkin/src/cli/handoff-questions.mjs:107
Change == /\ Pending
          /\ current' \in BOOLEAN /\ duplicate' \in BOOLEAN
          /\ published' \in BOOLEAN /\ occupied' \in BOOLEAN
          /\ UNCHANGED <<phase, clock, shows>>

\* The sending turn finished shortly before expiry; use its timestamp once.
\* code: packages/hobkin/src/cli/handoff-questions.mjs:101
Extend == /\ Pending /\ clock = "first"
          /\ clock' = "extension" /\ UNCHANGED <<phase, facts, shows>>

\* Both timer boundaries include the source-specific quiet interval and minimum breath.
\* code: packages/hobkin/src/cli/handoff-questions.mjs:116
Expire == /\ Pending /\ clock' = "elapsed"
          /\ phase' = IF Ready THEN "sheet" ELSE "withheld"
          /\ shows' = IF Ready THEN shows + 1 ELSE shows
          /\ UNCHANGED facts

\* code: packages/hobkin/src/cli/handoff-questions.mjs:105
Interrupt == /\ Pending /\ phase' = "cancelled" /\ UNCHANGED <<facts, clock, shows>>

\* Another call while one is waiting or on the sheet observes the reservation, not a second sheet.
\* Its refusal changes nothing here. Only a sheet can return an answer or Later.
\* code: packages/hobkin/src/cli/questions.mjs:144
Finish == /\ phase = "sheet"
          /\ phase' \in {"answered", "later", "stopped", "unavailable"}
          /\ UNCHANGED <<facts, clock, shows>>

Next == Change \/ Extend \/ Expire \/ Interrupt \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Expire)
TimerReleases == Pending ~> ~Pending

TypeOK == /\ phase \in {"waiting", "sheet", "withheld", "cancelled", "answered", "later", "stopped", "unavailable"}
          /\ clock \in {"first", "extension", "elapsed"}
          /\ current \in BOOLEAN /\ duplicate \in BOOLEAN
          /\ published \in BOOLEAN /\ occupied \in BOOLEAN /\ shows \in 0..1
Safe == /\ (phase \in {"waiting", "cancelled", "withheld"} => shows = 0)
        /\ (phase \in {"sheet", "answered", "later", "stopped", "unavailable"} =>
              shows = 1 /\ Ready /\ clock = "elapsed")
Inv == TypeOK /\ Safe

THEOREM Initial == Init => Inv
BY SMT DEF Init, Pending, Inv, TypeOK, Safe, Ready

THEOREM Step == Inv /\ [Next]_vars => Inv'
<1>1. Inv /\ Change => Inv' BY SMT DEF Inv, TypeOK, Safe, Ready, Change, Pending
<1>2. Inv /\ Extend => Inv' BY SMT DEF Inv, TypeOK, Safe, Ready, Extend, Pending, facts
<1>3. Inv /\ Expire => Inv' BY SMT DEF Inv, TypeOK, Safe, Ready, Expire, Pending, facts
<1>4. Inv /\ Interrupt => Inv' BY SMT DEF Inv, TypeOK, Safe, Ready, Interrupt, Pending, facts
<1>5. Inv /\ Finish => Inv' BY SMT DEF Inv, TypeOK, Safe, Ready, Finish, facts
<1>6. Inv /\ UNCHANGED vars => Inv' BY DEF Inv, TypeOK, Safe, Ready, vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next

THEOREM AlwaysSafe == Spec => []Inv
BY Initial, Step, PTL DEF Spec
====
