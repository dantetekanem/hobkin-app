---- MODULE MemoryNowVersion ----
\* models: packages/hobkin/src/cli/memory-window.mjs
CONSTANT Values
VARIABLES current, supplied, before, ok
vars == <<current, supplied, before, ok>>

\* words: Start with a list and its own current version.
Init == \E v \in Values : current = v /\ supplied = v /\ before = v /\ ok = TRUE

\* code: packages/hobkin/src/cli/memory-window.mjs:90
\* words: A valid list replacement is admitted only when its supplied version equals the current version.
Replace == \E s, n \in Values :
  /\ supplied' = s /\ before' = current
  /\ ok' = (s = current)
  /\ current' = IF s = current THEN n ELSE current

\* words: Refusing a stale replacement preserves the existing list.
Safe == /\ ok = (supplied = before)
        /\ (~ok => current = before)

THEOREM InitialSafe == Init => Safe
BY DEF Init, Safe

THEOREM ReplaceSafe == Replace => Safe'
BY DEF Replace, Safe
====
