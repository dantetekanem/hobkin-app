---- MODULE ToolLoading ----
\* models: packages/hobkin/src/cli/tool-loading-extension.mjs
\* words: Which tools a conversation declares, which ones wait in its list, how a tool reaches a model that would read
\* words: the whole conversation again if the list changed, and how all of it comes back after a restart.
EXTENDS TLAPS

\* Every tool the extensions register, the ones that are always loaded, the ones long enough to make waiting worth a step,
\* the ones Pi itself keeps until a search finds them, and the one that runs a tool the model read about in words.
CONSTANTS Tools, Start, Long, Found, Runner
ASSUME Given ==
  /\ Start \subseteq Tools /\ Long \subseteq Tools /\ Found \subseteq Tools \ Start
  /\ Runner \in Tools \ (Start \cup Found)

\* The process knows `phase`, `active`, `atOpen`, `waiting`, and whether the model in use `folds` the tools of a chat into
\* one list at its top, so that a new one makes it read everything again. Such a model gets a tool in words: `described`
\* are the tools it has read about, `describing` those it reads about in its next step, and `lent` those on for a script.
\* The transcript keeps `asked`, `declared`, `first`, `listed` and `told`, the tools whose words are still in it.
\* The provider keeps `sent`, the list of the last request. `again` says that it reads everything again anyway.
\* `offered` is history that no action reads: every tool that was on when the conversation began.
VARIABLES phase, active, atOpen, waiting, folds, described, describing, lent,
          asked, declared, first, listed, told, sent, again, offered
process == <<phase, active, atOpen, waiting, folds, described, describing, lent>>
kept == <<asked, declared, first, listed, told, sent, offered>>
vars == <<process, kept, again>>

\* words: Each variable holds what it should: a phase, a yes or no, or some of the tools.
TypeOK ==
  /\ phase \in {"open", "started"}
  /\ folds \in BOOLEAN /\ asked \in BOOLEAN /\ again \in BOOLEAN
  /\ active \in SUBSET Tools /\ atOpen \in SUBSET Tools /\ waiting \in SUBSET Tools
  /\ described \in SUBSET Tools /\ describing \in SUBSET Tools /\ lent \in SUBSET Tools
  /\ declared \in SUBSET Tools /\ first \in SUBSET Tools /\ listed \in SUBSET Tools
  /\ told \in SUBSET Tools /\ sent \in SUBSET Tools /\ offered \in SUBSET Tools

\* words: A new conversation opens. Pi has loaded what it registered, but for tools their own extension keeps off.
Init ==
  /\ phase = "open"
  /\ active \in SUBSET Tools
  /\ Start \subseteq active
  /\ atOpen = active
  /\ waiting = {} /\ folds = FALSE /\ described = {} /\ describing = {} /\ lent = {}
  /\ asked = FALSE /\ declared = {} /\ first = {} /\ listed = {} /\ told = {}
  /\ sent = {} /\ again = FALSE /\ offered = {}

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:254
\* words: The user or an extension switches a tool on before the first turn, which is worth reading everything again for.
SwitchOn(t) ==
  /\ phase = "open"
  /\ t \notin active \cup {Runner}
  /\ active' = active \cup {t}
  /\ again' = TRUE
  /\ UNCHANGED <<phase, atOpen, waiting, folds, described, describing, lent, kept>>

\* words: The tools that can wait: those the list already names, and those Pi loaded by itself that were never declared.
Could == {t \in Tools \ (Start \cup first \cup Found \cup {Runner}) :
            t \in listed \/ (t \in active /\ t \in atOpen /\ t \notin declared)}
\* words: Waiting is worth an extra step.
Worth == Could \cap Long # {}
\* words: What stays on: tools that do not wait, that were declared before, or that were switched on.
Kept == {t \in active : t \notin Could \/ t \in declared \/ t \notin atOpen}

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:277
\* words: The runner is on for a model that needs it, and otherwise only where the conversation declared it before.
WithRunner(on, need) ==
  IF need THEN on \cup {Runner} ELSE IF Runner \in declared THEN on ELSE on \ {Runner}
\* words: What is on and left off the list: the tools a model has in words, or the runner where nothing is in words.
Hidden(need, inWords) == IF need THEN inWords ELSE {Runner}

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:285
\* words: The first turn here decides what waits, for whichever model is in use, and its request carries the list.
Begin(need) ==
  /\ phase = "open"
  /\ phase' = "started"
  /\ waiting' = IF Worth THEN Could ELSE {}
  /\ listed' = IF Worth THEN Could ELSE {}
  /\ active' = WithRunner(IF Worth THEN Kept ELSE active, need)
  /\ declared' = active'
  /\ first' = IF asked THEN first ELSE active'
  /\ offered' = IF asked THEN offered ELSE active \ {Runner}
  /\ folds' = need
  /\ described' = IF need THEN told ELSE {}
  /\ sent' = active' \ Hidden(need, told)
  /\ asked' = TRUE
  /\ again' = FALSE
  /\ UNCHANGED <<atOpen, describing, lent, told>>

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:138
\* words: A tool goes on the list: found by the search, named in a script, or called too early.
Load(t) ==
  /\ phase = "started" /\ ~folds
  /\ t \in (waiting \cup Found) \ active
  /\ active' = active \cup {t}
  /\ UNCHANGED <<phase, atOpen, waiting, folds, described, describing, lent, kept, again>>

\* words: The tools the model can call by their own names, from their place on the list.
OnList == active \ (described \cup describing \cup lent)

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:148
\* words: A model that folds gets a tool in words: found by the search, asked for again, or called too early.
Tell(t) ==
  /\ phase = "started" /\ folds
  /\ t \in (waiting \cup Found) \ OnList
  /\ active' = active \cup {t}
  /\ describing' = describing \cup {t}
  /\ told' = told \cup {t}
  /\ UNCHANGED <<phase, atOpen, waiting, folds, described, lent, asked, declared, first, listed, sent, offered, again>>

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:302
\* words: On such a model a waiting tool that a script names is on for that script alone.
Lend(t) ==
  /\ phase = "started" /\ folds
  /\ t \in waiting \ active
  /\ active' = active \cup {t}
  /\ lent' = lent \cup {t}
  /\ UNCHANGED <<phase, atOpen, waiting, folds, described, describing, kept, again>>

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:186
\* words: The runner runs a tool the model has read about. It is off when a process ended right after the search.
Run(t) ==
  /\ phase = "started" /\ folds
  /\ t \in described \ active
  /\ active' = active \cup {t}
  /\ UNCHANGED <<phase, atOpen, waiting, folds, described, describing, lent, kept, again>>

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:305
\* words: A step ends. The model reads what was described in it, and a tool that was only lent goes off.
StepEnds ==
  /\ phase = "started"
  /\ described' = described \cup describing
  /\ active' = active \ (lent \ (described \cup describing))
  /\ describing' = {} /\ lent' = {}
  /\ UNCHANGED <<phase, atOpen, waiting, folds, kept, again>>

\* words: The next request declares what was loaded since the last one, and the transcript keeps that.
Ask ==
  /\ phase = "started" /\ describing = {} /\ lent = {}
  /\ declared' = active
  /\ sent' = active \ Hidden(folds, described)
  /\ again' = FALSE
  /\ UNCHANGED <<process, asked, first, listed, told, offered>>

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:282
\* words: The user changes the model, in the middle of a step or not. The new one reads everything once.
Switch(need) ==
  /\ phase = "started"
  /\ folds' = need
  /\ active' = WithRunner(active, need)
  /\ described' = IF need THEN told ELSE {}
  /\ describing' = IF need THEN describing ELSE {}
  /\ lent' = IF need THEN lent ELSE {}
  /\ again' = TRUE
  /\ UNCHANGED <<phase, atOpen, waiting, kept>>

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:283
\* words: Between two steps a compaction, or an extension that cuts old answers, drops the words of some tools.
Compact ==
  /\ asked /\ describing = {} /\ lent = {}
  /\ told' \in SUBSET told
  /\ described' = IF phase = "started" /\ folds THEN told' ELSE {}
  /\ again' = TRUE
  /\ UNCHANGED <<phase, active, atOpen, waiting, folds, describing, lent, asked, declared, first, listed, sent, offered>>

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:225
\* words: A new process opens the conversation, wherever the old one ended. Pi loads what was declared, and any of the
\* words: listed tools that never were, or the runner: the others their own extension hides.
Reopen ==
  /\ phase = "started"
  /\ phase' = "open"
  /\ \E back \in SUBSET ((listed \cup {Runner}) \ declared) :
        /\ active' = declared \cup back
        /\ atOpen' = declared \cup back
  /\ waiting' = {} /\ described' = {} /\ describing' = {} /\ lent' = {}
  /\ UNCHANGED <<folds, kept, again>>

Next ==
  \/ \E t \in Tools : SwitchOn(t) \/ Load(t) \/ Tell(t) \/ Lend(t) \/ Run(t)
  \/ \E need \in BOOLEAN : Begin(need) \/ Switch(need)
  \/ StepEnds
  \/ Ask
  \/ Compact
  \/ Reopen
Spec == Init /\ [][Next]_vars

\* words: The tools every job uses are always on.
StartStays == Start \subseteq active
\* words: A tool the model was told of stays on.
DeclaredIsOn == declared \subseteq active
\* words: The first request declares no tool that the list says waits.
FirstIsLean == first \cap listed = {}
\* words: Nothing is lost: each tool the conversation began with is on, or waits where the search can load it.
NothingLost == phase = "started" => offered \subseteq active \cup waiting
\* words: Every tool the list names can be loaded.
ListIsTrue == phase = "started" => listed = waiting
\* words: A model that has a tool in words has the runner on its list.
RunnerIsThere == phase = "started" /\ folds => Runner \in active \ (described \cup describing)
\* words: The last request listed all that is on, but for the tools whose words the conversation has, or for the runner
\* words: on a model that has nothing in words.
SentIsTrue == asked /\ ~again => sent = declared \ Hidden(folds, told)
\* words: Once a request carried the list, or none, no later one carries another, so the prompt is not sent again.
ListStays == [][asked => listed' = listed]_vars
\* words: No request takes back a tool an earlier one declared.
DeclaredStays == [][declared \subseteq declared']_vars
\* words: A tool switched on before a turn is on in it.
SwitchedOnStays == [][phase = "open" => (active \ atOpen) \subseteq active']_vars
\* words: While the model stays and nothing else makes the provider read again, a model that folds is sent the very same
\* words: list, after a restart too, and any other model the same list with new tools at its end.
SentStays == [][asked /\ ~again /\ folds' = folds => IF folds THEN sent' = sent ELSE sent \subseteq sent']_vars
\* words: Only a tool that waits, here or with Pi, is ever loaded. One that is off for another reason stays off.
OffStays == [][phase = "started" => active' \ active \subseteq waiting \cup Found \cup listed \cup {Runner}]_vars
\* words: In a running conversation nothing goes off but what was lent, and the runner where no request declared it.
LoadedStays == [][phase' = "started" /\ phase = "started" => active \ (lent \cup {Runner}) \subseteq active']_vars

\* words: What the transcript, the process and the provider keep between steps, which is what the proof carries.
Kept_Between ==
  /\ phase = "started" => asked
  /\ ~asked => declared = {} /\ first = {} /\ listed = {} /\ offered = {} /\ told = {}
  /\ asked => Start \subseteq declared /\ first \subseteq declared
  /\ listed \cap (Start \cup first \cup Found \cup {Runner}) = {}
  /\ listed # {} => listed \cap Long # {}
  /\ offered \subseteq declared \cup listed
  /\ asked /\ phase = "open" => atOpen \subseteq declared \cup listed \cup {Runner}
  /\ phase = "open" /\ ~again => active = atOpen
  /\ told \subseteq listed \cup Found
  /\ phase = "open" \/ ~folds => described = {} /\ describing = {} /\ lent = {}
  /\ phase = "started" /\ folds => told = described \cup describing
  /\ lent \subseteq listed \ declared
  /\ asked /\ ~again /\ folds => Runner \in declared
  /\ phase = "started" /\ ~again /\ folds => active \subseteq declared \cup told \cup lent
Inv == TypeOK /\ StartStays /\ DeclaredIsOn /\ FirstIsLean /\ NothingLost /\ ListIsTrue /\ RunnerIsThere /\ SentIsTrue
       /\ Kept_Between

\* words: A new conversation satisfies the invariant.
LEMMA InitHolds == Init => Inv
BY Given DEF Init, Inv, TypeOK, StartStays, DeclaredIsOn, FirstIsLean, NothingLost, ListIsTrue, RunnerIsThere, SentIsTrue,
  Kept_Between

\* words: On reopening, the tools that can wait are the ones the list names, so the first turn writes the same list.
LEMMA SameList == Inv /\ asked /\ phase = "open" => Could = listed /\ (Worth <=> listed # {})
BY Given DEF Inv, TypeOK, Kept_Between, Could, Worth

\* words: What the first turn leaves on: all of it was on, and it has what the conversation declared.
Left == IF Worth THEN Kept ELSE active
LEMMA LeftIsOn == Inv /\ phase = "open" => Left \subseteq active /\ declared \subseteq Left /\ Start \subseteq Left
BY Given DEF Inv, TypeOK, StartStays, DeclaredIsOn, Left, Kept, Could
\* words: On reopening with nothing switched on, that is what was declared, and perhaps the runner.
LEMMA LeftIsSame == Inv /\ asked /\ phase = "open" /\ ~again => Left \subseteq declared \cup {Runner}
BY SameList DEF Inv, TypeOK, Kept_Between, Left, Kept

\* words: Every step keeps the invariant.
LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE Given DEF Inv, TypeOK, StartStays, DeclaredIsOn, FirstIsLean, NothingLost, ListIsTrue, RunnerIsThere, SentIsTrue,
      Kept_Between, kept, process, Hidden
<1>1. CASE \E t \in Tools : SwitchOn(t)
  BY <1>1 DEF SwitchOn
<1>2. CASE \E need \in BOOLEAN : Begin(need)
  <2> PICK need \in BOOLEAN : Begin(need)
    BY <1>2
  <2>1. active' = WithRunner(Left, need) /\ declared' = active' /\ sent' = active' \ Hidden(need, told)
    BY DEF Begin, Left
  <2>2. CASE asked
    <3>1. listed' = listed /\ waiting' = listed
      BY <2>2, SameList DEF Begin
    <3> QED
      BY <2>1, <2>2, <3>1, LeftIsOn, LeftIsSame DEF Begin, WithRunner
  <2>3. CASE ~asked
    BY <2>1, <2>3, LeftIsOn DEF Begin, WithRunner, Left, Could, Worth, Kept
  <2> QED
    BY <2>2, <2>3
<1>3. CASE \E t \in Tools : Load(t)
  BY <1>3 DEF Load
<1>4. CASE \E t \in Tools : Tell(t)
  BY <1>4 DEF Tell, OnList
<1>5. CASE \E t \in Tools : Lend(t)
  BY <1>5 DEF Lend
<1>6. CASE \E t \in Tools : Run(t)
  BY <1>6 DEF Run
<1>7. CASE StepEnds
  BY <1>7 DEF StepEnds
<1>8. CASE Ask
  BY <1>8 DEF Ask
<1>9. CASE \E need \in BOOLEAN : Switch(need)
  BY <1>9 DEF Switch, WithRunner
<1>10. CASE Compact
  BY <1>10 DEF Compact
<1>11. CASE Reopen
  BY <1>11 DEF Reopen
<1>12. CASE UNCHANGED vars
  BY <1>12 DEF vars
<1> QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12 DEF Next

\* words: The invariant holds in every conversation, for any number of tools, restarts and changes of model.
THEOREM AlwaysInv == Spec => []Inv
<1>1. Init => Inv
  BY InitHolds
<1>2. Inv /\ [Next]_vars => Inv'
  BY StepKeeps
<1> QED
  BY <1>1, <1>2, PTL DEF Spec

\* words: No later request carries another list.
LEMMA StepKeepsList == Inv /\ [Next]_vars => (asked => listed' = listed)
<1> SUFFICES ASSUME Inv, [Next]_vars, asked PROVE listed' = listed
  OBVIOUS
<1>1. CASE \E need \in BOOLEAN : Begin(need)
  BY <1>1, SameList DEF Begin
<1>2. CASE ~\E need \in BOOLEAN : Begin(need)
  BY <1>2 DEF Next, SwitchOn, Load, Tell, Lend, Run, StepEnds, Ask, Switch, Compact, Reopen, vars, kept, process
<1> QED
  BY <1>1, <1>2
THEOREM ListNeverChanges == Spec => ListStays
BY AlwaysInv, StepKeepsList, PTL DEF Spec, ListStays

\* words: No request takes back a declared tool.
LEMMA StepKeepsDeclared == Inv /\ [Next]_vars => declared \subseteq declared'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE declared \subseteq declared'
  OBVIOUS
<1>1. CASE \E need \in BOOLEAN : Begin(need)
  BY <1>1, LeftIsOn DEF Begin, Left, WithRunner, Inv
<1>2. CASE Ask
  BY <1>2 DEF Ask, Inv, DeclaredIsOn
<1>3. CASE ~(\E need \in BOOLEAN : Begin(need)) /\ ~Ask
  BY <1>3 DEF Next, SwitchOn, Load, Tell, Lend, Run, StepEnds, Switch, Compact, Reopen, vars, kept, process
<1> QED
  BY <1>1, <1>2, <1>3
THEOREM DeclaredNeverShrinks == Spec => DeclaredStays
BY AlwaysInv, StepKeepsDeclared, PTL DEF Spec, DeclaredStays

\* words: A model that folds is sent the same list again, and any other model gets new tools at its end.
LEMMA StepKeepsSent ==
  Inv /\ [Next]_vars => (asked /\ ~again /\ folds' = folds => IF folds THEN sent' = sent ELSE sent \subseteq sent')
<1> SUFFICES ASSUME Inv, [Next]_vars, asked, ~again, folds' = folds
             PROVE IF folds THEN sent' = sent ELSE sent \subseteq sent'
  OBVIOUS
<1> USE DEF Inv, TypeOK, DeclaredIsOn, SentIsTrue, Kept_Between, Hidden
<1>1. CASE \E need \in BOOLEAN : Begin(need)
  <2> PICK need \in BOOLEAN : Begin(need)
    BY <1>1
  <2>1. need = folds /\ sent' = WithRunner(Left, folds) \ Hidden(folds, told)
    BY DEF Begin, Left
  <2>2. declared \subseteq Left /\ Left \subseteq declared \cup {Runner}
    BY LeftIsOn, LeftIsSame DEF Begin
  <2>3. CASE folds
    <3>1. WithRunner(Left, folds) = declared
      BY <2>2, <2>3 DEF WithRunner
    <3> QED
      BY <2>1, <2>3, <3>1
  <2>4. CASE ~folds
    BY <2>1, <2>2, <2>4 DEF WithRunner
  <2> QED
    BY <2>3, <2>4
<1>2. CASE Ask
  BY <1>2 DEF Ask
<1>3. CASE ~(\E need \in BOOLEAN : Begin(need)) /\ ~Ask
  BY <1>3 DEF Next, SwitchOn, Load, Tell, Lend, Run, StepEnds, Switch, Compact, Reopen, vars, kept, process
<1> QED
  BY <1>1, <1>2, <1>3
THEOREM SentNeverChanges == Spec => SentStays
BY AlwaysInv, StepKeepsSent, PTL DEF Spec, SentStays

\* words: A tool that is off for a reason of its own is never switched on in a running conversation.
LEMMA StepKeepsOff ==
  Inv /\ [Next]_vars => (phase = "started" => active' \ active \subseteq waiting \cup Found \cup listed \cup {Runner})
<1> SUFFICES ASSUME Inv, [Next]_vars, phase = "started"
             PROVE active' \ active \subseteq waiting \cup Found \cup listed \cup {Runner}
  OBVIOUS
<1> QED
  BY DEF Inv, DeclaredIsOn, RunnerIsThere, Kept_Between, Next, SwitchOn, Begin, Load, Tell, Lend, Run, StepEnds, Ask, Switch,
    WithRunner, Compact, Reopen, vars, kept, process
THEOREM OffNeverLoads == Spec => OffStays
BY AlwaysInv, StepKeepsOff, PTL DEF Spec, OffStays

\* words: Nothing that was loaded goes off, a change of model included.
LEMMA StepKeepsLoaded ==
  Inv /\ [Next]_vars => (phase' = "started" /\ phase = "started" => active \ (lent \cup {Runner}) \subseteq active')
<1> SUFFICES ASSUME Inv, [Next]_vars, phase = "started", phase' = "started"
             PROVE active \ (lent \cup {Runner}) \subseteq active'
  OBVIOUS
<1> QED
  BY DEF Next, SwitchOn, Begin, Load, Tell, Lend, Run, StepEnds, Ask, Switch, WithRunner, Compact, Reopen, vars, kept, process
THEOREM LoadedNeverGoes == Spec => LoadedStays
BY AlwaysInv, StepKeepsLoaded, PTL DEF Spec, LoadedStays
====
