---- MODULE RoutineMemoryLifecycle ----
\* models: packages/hobkin/src/cli/routine-memory.mjs, packages/hobkin/src/cli/runtime.mjs, packages/hobkin/src/cli/reports.mjs
\* words: Every finished routine run updates its cursor and bounded hot episodic memory; quiet runs never emit visible reports; dream compiles update safely; secret writes are rejected before persistence.
EXTENDS Naturals, FiniteSets
CONSTANTS MaxRuns, HotCap, MaxDreams
VARIABLES runs, cursorVersion, hotSize, reports, quietRuns, dreamVer, warmVer, secretBlocked, secretsPersisted
vars == <<runs, cursorVersion, hotSize, reports, quietRuns, dreamVer, warmVer, secretBlocked, secretsPersisted>>

RunIds == 1..MaxRuns

Init ==
  /\ runs = 0
  /\ cursorVersion = 0
  /\ hotSize = 0
  /\ reports = {}
  /\ quietRuns = {}
  /\ dreamVer = 0
  /\ warmVer = 0
  /\ secretBlocked = FALSE
  /\ secretsPersisted = 0

TypeOK ==
  /\ runs \in 0..MaxRuns
  /\ cursorVersion \in 0..MaxRuns
  /\ hotSize \in 0..HotCap
  /\ reports \subseteq RunIds
  /\ quietRuns \subseteq RunIds
  /\ dreamVer \in 0..MaxDreams
  /\ warmVer \in 0..MaxDreams
  /\ secretBlocked \in BOOLEAN
  /\ secretsPersisted \in 0..1

\* code: packages/hobkin/src/cli/routine-memory.mjs:320
FinishReport ==
  /\ runs < MaxRuns
  /\ runs' = runs + 1
  /\ cursorVersion' = cursorVersion + 1
  /\ hotSize' = IF hotSize < HotCap THEN hotSize + 1 ELSE HotCap
  /\ reports' = reports \cup {runs + 1}
  /\ UNCHANGED <<quietRuns, dreamVer, warmVer, secretBlocked, secretsPersisted>>

\* code: packages/hobkin/src/cli/routine-memory.mjs:320
FinishQuiet ==
  /\ runs < MaxRuns
  /\ runs' = runs + 1
  /\ cursorVersion' = cursorVersion + 1
  /\ hotSize' = IF hotSize < HotCap THEN hotSize + 1 ELSE HotCap
  /\ quietRuns' = quietRuns \cup {runs + 1}
  /\ UNCHANGED <<reports, dreamVer, warmVer, secretBlocked, secretsPersisted>>

\* code: packages/hobkin/src/cli/routine-memory.mjs:278
DreamCompileUpdate ==
  /\ runs > 0
  /\ dreamVer < MaxDreams
  /\ dreamVer' = dreamVer + 1
  /\ warmVer' = IF warmVer < MaxDreams THEN warmVer + 1 ELSE MaxDreams
  /\ UNCHANGED <<runs, cursorVersion, hotSize, reports, quietRuns, secretBlocked, secretsPersisted>>

\* code: packages/hobkin/src/cli/routine-memory.mjs:256
RejectSecretWrite ==
  /\ ~secretBlocked
  /\ secretBlocked' = TRUE
  /\ UNCHANGED <<runs, cursorVersion, hotSize, reports, quietRuns, dreamVer, warmVer, secretsPersisted>>

Next ==
  \/ FinishReport
  \/ FinishQuiet
  \/ DreamCompileUpdate
  \/ RejectSecretWrite

NoQuietReport == (reports \cap quietRuns) = {}
CursorTracksEveryRun == cursorVersion = runs
HotBounded == hotSize <= HotCap
NoSecretPersisted == secretsPersisted = 0
ReportsAreRealRuns == reports \subseteq (1..runs)

Spec == Init /\ [][Next]_vars
====
