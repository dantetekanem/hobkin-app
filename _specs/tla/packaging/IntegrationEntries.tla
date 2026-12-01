---- MODULE IntegrationEntries ----
\* models: scripts/package/rules.ts, scripts/package/stage.ts
VARIABLES files, staged
vars == <<files, staged>>
\* words: Each token represents a distinct candidate path under integrations.
Eligible == {"a-manifest", "a-host", "b-manifest", "b-host"}
Other == {"a-window", "a-test", "invalid-folder-host", "root-file"}
Paths == Eligible \cup Other
\* words: A fresh package begins with an arbitrary listing and no selected entries.
Init == /\ files \in SUBSET Paths /\ staged = {"pending"}
\* code: scripts/package/rules.ts:87
\* words: Selecting entries includes exactly the manifest and host files in valid folders.
Select == /\ staged' = files \cap Eligible /\ UNCHANGED files
\* words: The selected entry set excludes window and test sources and includes every eligible entry.
Safety == /\ files \subseteq Paths
          /\ (staged = {"pending"} \/ staged = files \cap Eligible)
THEOREM InitialSafety == Init => Safety
BY DEF Init, Safety
THEOREM StepSafety == Safety /\ Select => Safety'
BY DEF Safety, Select
====
