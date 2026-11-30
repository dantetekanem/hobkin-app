---- MODULE BlockVisibilityMigration ----
EXTENDS TLAPS
\* models: ui/src/features/settings/rules.ts
VARIABLES old, saved, loaded
\* words: A complete saved visibility preference has four Boolean choices.
Kinds == [change : BOOLEAN, shell : BOOLEAN, looks : BOOLEAN, other : BOOLEAN]
\* words: Older saves close code changes while preserving the other choices.
Migrate(o, s) == IF o THEN [s EXCEPT !.change = FALSE] ELSE s
\* words: Start with all blocks closed.
Init == old = FALSE /\ saved = [change |-> FALSE, shell |-> FALSE, looks |-> FALSE, other |-> FALSE] /\ loaded = saved
\* code: ui/src/features/settings/rules.ts:129
\* words: Load a saved complete preference from either side of the migration version.
Load(o, s) == old' = o /\ saved' = s /\ loaded' = Migrate(o, s)
\* words: Observe any saved preference and migration version class.
Next == \E o \in BOOLEAN, s \in Kinds : Load(o, s)
\* words: Loading preserves all other choices and closes code changes only for old saves.
Safety == loaded.shell = saved.shell /\ loaded.looks = saved.looks /\ loaded.other = saved.other /\ loaded.change = (saved.change /\ ~old)
THEOREM InitialSafety == Init => Safety
BY SMT DEF Init, Safety
THEOREM StepSafety == Next => Safety'
BY SMT DEF Next, Load, Safety, Migrate, Kinds
====
