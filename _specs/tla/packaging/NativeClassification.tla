---- MODULE NativeClassification ----
\* models: scripts/package/binaries.ts, scripts/package/stage.ts
VARIABLES chip, folder, archs, result

\* words: The bounded input universe covers both Mac chips and representative Mach-O folder and slice combinations.
Chips == {"arm64", "x64"}
Folders == {"arm64", "x64", "universal", "linux", "native"}
Slices == {"arm64", "x64", "universal"}

\* words: Foreign folders are omitted before checking the Mach-O slices.
Foreign(c,f) == f = "linux" \/ (f \in Chips /\ f # c)
\* words: A native or universal slice runs on the chosen chip.
Compatible(c,a) == a = c \/ a = "universal"
\* words: Each observation yields exactly one classification.
Classify(c,f,a) == IF Foreign(c,f) THEN "drop" ELSE IF Compatible(c,a) THEN "keep" ELSE "reject"
\* words: Begin with a compatible native file.
Init == /\ chip = "arm64" /\ folder = "native" /\ archs = "arm64" /\ result = "keep"
\* code: scripts/package/stage.ts:281
\* words: Observe a single Mach-O file, independent of previous observations.
Observe == \E c \in Chips, f \in Folders, a \in Slices :
    /\ chip' = c /\ folder' = f /\ archs' = a /\ result' = Classify(c,f,a)
\* words: Observation is the only transition.
Next == Observe
\* words: Keeping a file requires a compatible slice and no foreign folder; dropping requires a foreign folder.
Safe == /\ (result = "keep" => ~Foreign(chip,folder) /\ Compatible(chip,archs))
        /\ (result = "drop" => Foreign(chip,folder))
THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Foreign, Compatible, Chips
THEOREM StepSafety == Next => Safe'
BY DEF Next, Observe, Classify, Safe, Foreign, Compatible
====
