---- MODULE ToolLoading ----
\* models: packages/hobkin/src/cli/tool-loading-extension.mjs
\* words: Which tools a conversation declares, which ones wait in its list, and how both come back after a restart.
EXTENDS TLAPS

\* Every tool the extensions register, the ones that are always loaded, and the ones long enough to make waiting worth a step.
CONSTANTS Tools, Start, Long
ASSUME Given == Start \subseteq Tools /\ Long \subseteq Tools

\* The process knows `phase`, `active`, `atOpen` and `waiting`. The transcript keeps `asked`, `declared`, `first` and `listed`.
\* `offered` is history that no action reads: every tool that was on when the conversation began.
VARIABLES phase, active, atOpen, waiting, asked, declared, first, listed, offered
vars == <<phase, active, atOpen, waiting, asked, declared, first, listed, offered>>

\* words: Each variable holds what it should: a phase, a yes or no, or some of the tools.
TypeOK ==
  /\ phase \in {"open", "started"}
  /\ asked \in BOOLEAN
  /\ active \in SUBSET Tools
  /\ atOpen \in SUBSET Tools
  /\ waiting \in SUBSET Tools
  /\ declared \in SUBSET Tools
  /\ first \in SUBSET Tools
  /\ listed \in SUBSET Tools
  /\ offered \in SUBSET Tools

\* words: A new conversation opens. Pi has loaded what it registered, but for tools their own extension keeps off.
Init ==
  /\ phase = "open"
  /\ active \in SUBSET Tools
  /\ Start \subseteq active
  /\ atOpen = active
  /\ waiting = {}
  /\ asked = FALSE
  /\ declared = {}
  /\ first = {}
  /\ listed = {}
  /\ offered = {}

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:179
\* words: The user or an extension switches a tool on before the first turn.
SwitchOn(t) ==
  /\ phase = "open"
  /\ t \notin active
  /\ active' = active \cup {t}
  /\ UNCHANGED <<phase, atOpen, waiting, asked, declared, first, listed, offered>>

\* words: The tools that can wait: those the list already names, and those Pi loaded by itself that were never declared.
Could == {t \in Tools \ (Start \cup first) :
            t \in listed \/ (t \in active /\ t \in atOpen /\ t \notin declared)}
\* words: Waiting is worth an extra step.
Worth == Could \cap Long # {}
\* words: What stays on: tools that do not wait, that were declared before, or that were switched on.
Kept == {t \in active : t \notin Could \/ t \in declared \/ t \notin atOpen}

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:168
\* words: The first turn here decides what waits, and its request declares what is on and carries the list.
Begin ==
  /\ phase = "open"
  /\ phase' = "started"
  /\ waiting' = IF Worth THEN Could ELSE {}
  /\ listed' = IF Worth THEN Could ELSE {}
  /\ active' = IF Worth THEN Kept ELSE active
  /\ declared' = IF Worth THEN Kept ELSE active
  /\ first' = IF asked THEN first ELSE IF Worth THEN Kept ELSE active
  /\ offered' = IF asked THEN offered ELSE active
  /\ asked' = TRUE
  /\ UNCHANGED atOpen

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:122
\* words: A waiting tool is loaded: by the search, by a script that names it, or by a call that came too early.
Load(t) ==
  /\ phase = "started"
  /\ t \in waiting \ active
  /\ active' = active \cup {t}
  /\ UNCHANGED <<phase, atOpen, waiting, asked, declared, first, listed, offered>>

\* words: The next request declares what was loaded since the last one, and the transcript keeps that.
Send ==
  /\ phase = "started"
  /\ declared # active
  /\ declared' = active
  /\ UNCHANGED <<phase, active, atOpen, waiting, asked, first, listed, offered>>

\* code: packages/hobkin/src/cli/tool-loading-extension.mjs:154
\* words: A new process opens the conversation. Pi loads what was declared, and any of the listed tools that never were:
\* words: the others their own extension hides. A load that no request declared is forgotten with the old process.
Reopen ==
  /\ phase = "started"
  /\ phase' = "open"
  /\ \E back \in SUBSET (listed \ declared) :
        /\ active' = declared \cup back
        /\ atOpen' = declared \cup back
  /\ waiting' = {}
  /\ UNCHANGED <<asked, declared, first, listed, offered>>

Next ==
  \/ \E t \in Tools : SwitchOn(t)
  \/ Begin
  \/ \E t \in Tools : Load(t)
  \/ Send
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
\* words: Once a request carried the list, or none, no later one carries another, so the prompt is not sent again.
ListStays == [][asked => listed' = listed]_vars
\* words: No request takes back a tool an earlier one declared.
DeclaredStays == [][declared \subseteq declared']_vars
\* words: A tool switched on before a turn is on in it.
SwitchedOnStays == [][phase = "open" => (active \ atOpen) \subseteq active']_vars

\* words: What the transcript and the process keep between steps, which is what the proof carries.
Kept_Between ==
  /\ phase = "started" => asked
  /\ ~asked => declared = {} /\ first = {} /\ listed = {} /\ offered = {}
  /\ asked => Start \subseteq declared /\ first \subseteq declared
  /\ listed \cap (Start \cup first) = {}
  /\ listed # {} => listed \cap Long # {}
  /\ offered \subseteq declared \cup listed
  /\ asked /\ phase = "open" => atOpen \subseteq declared \cup listed
Inv == TypeOK /\ StartStays /\ DeclaredIsOn /\ FirstIsLean /\ NothingLost /\ ListIsTrue /\ Kept_Between

\* words: A new conversation satisfies the invariant.
LEMMA InitHolds == Init => Inv
BY Given DEF Init, Inv, TypeOK, StartStays, DeclaredIsOn, FirstIsLean, NothingLost, ListIsTrue, Kept_Between

\* words: On reopening, the tools that can wait are the ones the list names, so the first turn writes the same list.
LEMMA SameList == Inv /\ asked /\ phase = "open" => Could = listed /\ (Worth <=> listed # {})
BY Given DEF Inv, TypeOK, Kept_Between, Could, Worth

\* words: Every step keeps the invariant.
LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE Given DEF Inv, TypeOK, StartStays, DeclaredIsOn, FirstIsLean, NothingLost, ListIsTrue, Kept_Between
<1>1. CASE \E t \in Tools : SwitchOn(t)
  BY <1>1 DEF SwitchOn
<1>2. CASE Begin
  <2>1. CASE asked
    <3>1. Could = listed /\ (Worth <=> listed # {})
      BY <1>2, <2>1, SameList DEF Begin
    <3> QED
      BY <1>2, <2>1, <3>1 DEF Begin, Kept
  <2>2. CASE ~asked
    BY <1>2, <2>2 DEF Begin, Could, Worth, Kept
  <2> QED
    BY <2>1, <2>2
<1>3. CASE \E t \in Tools : Load(t)
  BY <1>3 DEF Load
<1>4. CASE Send
  BY <1>4 DEF Send
<1>5. CASE Reopen
  BY <1>5 DEF Reopen
<1>6. CASE UNCHANGED vars
  BY <1>6 DEF vars
<1> QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next

\* words: The invariant holds in every conversation, for any number of tools and restarts.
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
<1>1. CASE Begin
  BY <1>1, SameList DEF Begin
<1>2. CASE ~Begin
  BY <1>2 DEF Next, SwitchOn, Load, Send, Reopen, vars
<1> QED
  BY <1>1, <1>2
THEOREM ListNeverChanges == Spec => ListStays
BY AlwaysInv, StepKeepsList, PTL DEF Spec, ListStays

\* words: No request takes back a declared tool.
LEMMA StepKeepsDeclared == Inv /\ [Next]_vars => declared \subseteq declared'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE declared \subseteq declared'
  OBVIOUS
<1>1. CASE Begin
  BY <1>1 DEF Begin, Kept, Inv, DeclaredIsOn
<1>2. CASE Send
  BY <1>2 DEF Send, Inv, DeclaredIsOn
<1>3. CASE ~Begin /\ ~Send
  BY <1>3 DEF Next, SwitchOn, Load, Reopen, vars
<1> QED
  BY <1>1, <1>2, <1>3
THEOREM DeclaredNeverShrinks == Spec => DeclaredStays
BY AlwaysInv, StepKeepsDeclared, PTL DEF Spec, DeclaredStays
====
