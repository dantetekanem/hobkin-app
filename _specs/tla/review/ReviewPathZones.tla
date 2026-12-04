---- MODULE ReviewPathZones ----
\* models: packages/change-review/src/zones.ts
EXTENDS Naturals, TLAPS
VARIABLES component, kind, folder, stem, testFile, zone
vars == <<component, kind, folder, stem, testFile, zone>>
\* words: Normalized path facts represent root files, conventional named layers, ordinary folders or a component feature.
Kinds == {"root", "model", "folder", "feature"}
Components == {"-", "ui", "billing"}
Names == {"a", "b"}
\* words: Root ignores the file name; conventional layers use the normalized stem; other paths use the normalized folder.
Layer(k, f) == CASE k = "root" -> "root" [] k = "model" -> "model" [] k = "folder" -> f [] OTHER -> "graph"
Subject(k, f, s) == CASE k = "root" -> "root" [] k = "model" -> s [] OTHER -> f
\* words: A zone identifies the component, layer, subject and whether the layer is a test layer.
Identity(c, k, f, s, t) == <<c, Layer(k, f), Subject(k, f, s), t>>
Init == /\ component \in Components /\ kind \in Kinds /\ folder \in Names /\ stem \in Names
        /\ testFile \in BOOLEAN /\ zone = <<>>
\* code: packages/change-review/src/zones.ts:277
\* words: Compute the zone from normalized path facts alone.
Classify == zone' = Identity(component, kind, folder, stem, testFile)
            /\ UNCHANGED <<component, kind, folder, stem, testFile>>
Next == Classify
\* words: A classified path has the expected identity; the same facts cannot yield a different zone.
Safe == /\ component \in Components /\ kind \in Kinds /\ folder \in Names /\ stem \in Names /\ testFile \in BOOLEAN
        /\ zone \in {<<>>, Identity(component, kind, folder, stem, testFile)}
Spec == Init /\ [][Next]_vars
THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe
THEOREM Preservation == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Classify
\* words: Changing a root file name never changes its zone, and a mirrored test retains the code identity except its test layer.
THEOREM RootIdentity == \A c \in Components, f \in Names, a \in Names, b \in Names, t \in BOOLEAN:
  Identity(c, "root", f, a, t) = Identity(c, "root", f, b, t)
BY SMT DEF Identity, Layer, Subject
THEOREM MirrorIdentity == \A c \in Components, k \in Kinds, f \in Names, s \in Names:
  \A i \in 1..3: Identity(c, k, f, s, TRUE)[i] = Identity(c, k, f, s, FALSE)[i]
BY SMT DEF Identity
====
