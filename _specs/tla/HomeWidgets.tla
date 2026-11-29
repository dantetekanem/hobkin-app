---- MODULE HomeWidgets ----
\* models: host/src/home-widgets.ts, packages/hobkin/src/cli/widgets.mjs
\* words: The host runs Home's command widgets on their schedules and on Refresh, and keeps each run's result in the widget's file, which `hobkin widgets refresh` from a shell writes too (078-home-widgets).
EXTENDS Naturals, FiniteSets

\* Widgets on the board, the commands a widget can hold, "no value", and how many may run at once on their schedules.
CONSTANTS Widgets, Commands, None, MostAtOnce
ASSUME None \notin Commands
ASSUME MostAtOnce \in 1..Cardinality(Widgets)

\* cmd: the command the board holds for each widget now.
\* host: each widget's run in the host: idle, running the command it started with, or keeping its result after
\*   reading the widget's file. `by` says whether the schedule or the user's Refresh started it.
\* kept: each widget's file: the command its result belongs to, and the command whose output its body is, or None.
\* hostKept: history only, set by Keep and read by no rule. A shell's refresh writes the same file a host run does, so
\*   without it every state Keep reaches is also reached another way, and TLC credits Keep with none of its own.
VARIABLES cmd, host, kept, hostKept
vars == <<cmd, host, kept, hostKept>>

Kept == [key : Commands \cup {None}, body : Commands \cup {None}]
NoFile == [key |-> None, body |-> None]
Runs == [phase : {"idle", "running", "keeping"}, by : {"none", "schedule", "refresh"},
         run : Commands \cup {None}, ok : BOOLEAN, seen : Kept]
Idle == [phase |-> "idle", by |-> "none", run |-> None, ok |-> FALSE, seen |-> NoFile]

Running == {w \in Widgets : host[w].phase # "idle"}

\* What a run leaves in the file: its output, or after a failure the body it read for the same command.
Merge(seen, run, ok) ==
  IF ok THEN [key |-> run, body |-> run]
  ELSE [key |-> run, body |-> IF seen.key = run THEN seen.body ELSE None]

TypeOK == /\ cmd \in [Widgets -> Commands]
          /\ host \in [Widgets -> Runs]
          /\ kept \in [Widgets -> Kept]
          /\ hostKept \in [Widgets -> BOOLEAN]

\* words: A new board: each widget holds a command, nothing runs and no widget has a result yet.
Init == /\ cmd \in [Widgets -> Commands]
        /\ host = [w \in Widgets |-> Idle]
        /\ kept = [w \in Widgets |-> NoFile]
        /\ hostKept = [w \in Widgets |-> FALSE]

\* code: host/src/home-widgets.ts:110
\* words: On its tick the host starts a widget that is not running while fewer than MostAtOnce run. When one is due depends on time, which the model leaves free.
StartOnSchedule(w) ==
  /\ host[w].phase = "idle"
  /\ Cardinality(Running) < MostAtOnce
  /\ host' = [host EXCEPT ![w] = [Idle EXCEPT !.phase = "running", !.by = "schedule", !.run = cmd[w]]]
  /\ UNCHANGED <<cmd, kept, hostKept>>

\* code: host/src/home-widgets.ts:123
\* words: The user's Refresh starts a widget that is not running, whatever else runs. On one that runs, it waits for that run instead.
StartOnRefresh(w) ==
  /\ host[w].phase = "idle"
  /\ host' = [host EXCEPT ![w] = [Idle EXCEPT !.phase = "running", !.by = "refresh", !.run = cmd[w]]]
  /\ UNCHANGED <<cmd, kept, hostKept>>

\* code: packages/hobkin/src/cli/widgets.mjs:194
\* words: The command ends, well or not, and keeping its result first reads the widget's file.
Finish(w, ok) ==
  /\ host[w].phase = "running"
  /\ host' = [host EXCEPT ![w].phase = "keeping", ![w].ok = ok, ![w].seen = kept[w]]
  /\ UNCHANGED <<cmd, kept, hostKept>>

\* code: packages/hobkin/src/cli/widgets.mjs:199
\* words: Then it writes the file, and the widget is free to run again.
Keep(w) ==
  /\ host[w].phase = "keeping"
  /\ kept' = [kept EXCEPT ![w] = Merge(host[w].seen, host[w].run, host[w].ok)]
  /\ host' = [host EXCEPT ![w] = Idle]
  /\ hostKept' = [hostKept EXCEPT ![w] = TRUE]
  /\ UNCHANGED cmd

\* code: packages/hobkin/src/cli/widgets.mjs:350
\* words: `hobkin widgets refresh` in a shell runs the board's command and keeps its result in one step, beside the host's runs: it can land between a host run's read and its write.
ShellRefresh(w, ok) ==
  /\ kept' = [kept EXCEPT ![w] = Merge(kept[w], cmd[w], ok)]
  /\ UNCHANGED <<cmd, host, hostKept>>

\* code: packages/hobkin/src/cli/widgets.mjs:318
\* words: An agent changes a widget's command on the board, while a run of the old one may still be going.
ChangeCommand(w, c) ==
  /\ c # cmd[w]
  /\ cmd' = [cmd EXCEPT ![w] = c]
  /\ UNCHANGED <<host, kept, hostKept>>

Next == \/ \E w \in Widgets : StartOnSchedule(w)
        \/ \E w \in Widgets : StartOnRefresh(w)
        \/ \E w \in Widgets, ok \in BOOLEAN : Finish(w, ok)
        \/ \E w \in Widgets : Keep(w)
        \/ \E w \in Widgets, ok \in BOOLEAN : ShellRefresh(w, ok)
        \/ \E w \in Widgets, c \in Commands : ChangeCommand(w, c)

Spec == Init /\ [][Next]_vars

\* What Home draws for a widget: a result only when it belongs to the command the board holds now.
\* code: host/src/home-widgets.ts:137
Shown(w) == IF kept[w].key = cmd[w] THEN kept[w].body ELSE None

\* words: At most MostAtOnce widgets run on their schedules at once. A Refresh runs whatever else runs.
ScheduledWithinCap == Cardinality({w \in Widgets : host[w].phase # "idle" /\ host[w].by = "schedule"}) <= MostAtOnce

\* words: The host never runs one widget twice at once: a run belongs to one widget, and only an idle widget starts one.
OneRunAWidget == \A w \in Widgets : (host[w].phase = "idle") <=> (host[w].run = None)

\* words: A widget's file never holds another command's output under its command.
BodyFromItsCommand == \A w \in Widgets : kept[w].body \in {None, kept[w].key}

\* words: Home draws for a widget only what its current command printed.
ShowsOnlyCurrent == \A w \in Widgets : Shown(w) \in {None, cmd[w]}

\* words: A run that failed keeps the body it read for the same command; it never blanks it.
FailureKeepsItsRead ==
  [][\A w \in Widgets :
       (host[w].phase = "keeping" /\ ~host[w].ok /\ host[w].seen.key = host[w].run /\ host'[w].phase = "idle")
         => kept'[w].body = host[w].seen.body]_vars
====
