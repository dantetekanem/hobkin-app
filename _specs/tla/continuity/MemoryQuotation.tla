---- MODULE MemoryQuotation ----
\* models: ui/src/features/memory/groups.ts
CONSTANT Sources
VARIABLES source, hasWords, quoted
vars == <<source, hasWords, quoted>>

\* words: An absent source has no quotation.
Init == source = "absent" /\ hasWords = FALSE /\ quoted = FALSE

\* code: ui/src/features/memory/groups.ts:208
\* words: The page quotes words only from Chat or the window when words exist.
Display == \E s \in Sources, w \in BOOLEAN :
  /\ source' = s
  /\ hasWords' = w
  /\ quoted' = (s \in {"chat", "window"} /\ w)

\* words: A display always attributes words only to the allowed source labels.
Safe == quoted => source \in {"chat", "window"} /\ hasWords

THEOREM InitialSafe == Init => Safe
BY DEF Init, Safe

THEOREM DisplaySafe == Display => Safe'
BY DEF Display, Safe
====
