---- MODULE HistoryRead ----
\* models: host/src/history.ts
CONSTANTS Older, Newer, None
ASSUME Older # Newer /\ None \notin {Older, Newer}
VARIABLES files, listed, opened

\* words: Two completed conversations exist, with the newer one dated later.
Init == files = {Older, Newer} /\ listed = <<>> /\ opened = None

\* code: host/src/history.ts:170
\* words: Listing displays the newer conversation before the older one without changing either file.
List == listed' = <<Newer, Older>> /\ UNCHANGED <<files, opened>>

\* code: host/src/history.ts:187
\* words: Opening a conversation selects one existing record without changing it.
Open == \E id \in files : opened' = id /\ UNCHANGED <<files, listed>>

\* words: History allows listing and opening conversations.
Next == List \/ Open

\* words: History preserves both files and only shows existing records in date order.
Invariant == files = {Older, Newer} /\ listed \in {<<>>, <<Newer, Older>>} /\ opened \in {None, Older, Newer}

THEOREM Initial == Init => Invariant
BY DEF Init, Invariant

THEOREM Step == Invariant /\ Next => Invariant'
BY DEF Invariant, Next, List, Open

THEOREM ReadOnly == Next => files' = files
BY DEF Next, List, Open
====
