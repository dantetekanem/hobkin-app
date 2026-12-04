---- MODULE VersionNotice ----
\* models: ui/src/features/update/new-version.ts
EXTENDS TLC
VARIABLES last, stopped, shown, input
vars == <<last, stopped, shown, input>>
\* words: Two versions and one changed warning represent distinct notice keys.
Keys == {"v1", "v1-warning", "v2"}
\* words: A failed or unavailable read has no notice key.
Inputs == Keys \cup {"none"}
\* words: The window initially has no displayed notice.
Init == /\ last = "none" /\ stopped = FALSE
        /\ shown = FALSE /\ input = "none"
\* words: Only a live window with a new key may show a notice.
Allowed(k) == ~stopped /\ k \in Keys /\ k # last
\* code: ui/src/features/update/new-version.ts:22
\* words: A read displays a changed available key and remembers it.
Observe == \E k \in Inputs:
    /\ input' = k /\ shown' = Allowed(k)
    /\ last' = IF Allowed(k) THEN k ELSE last
    /\ UNCHANGED stopped
\* code: ui/src/features/update/new-version.ts:40
\* words: Closing the window permanently suppresses later notices.
Stop == /\ stopped' = TRUE /\ shown' = FALSE
        /\ UNCHANGED <<last, input>>
\* words: Reads and closing are the possible events.
Next == Observe \/ Stop
\* words: The model starts empty and permits these events.
Spec == Init /\ [][Next]_vars
\* words: A shown notice matches the remembered input and the window is live.
Safe == shown => (~stopped /\ last = input /\ input \in Keys)
THEOREM Init => Safe
BY DEF Init, Safe
THEOREM Safe /\ Next => Safe'
BY DEF Safe, Next, Observe, Stop, Allowed
THEOREM Observe => (shown' <=> Allowed(input'))
BY DEF Observe, Allowed
THEOREM stopped /\ Next => stopped' /\ ~shown'
BY DEF Next, Observe, Stop, Allowed
====
