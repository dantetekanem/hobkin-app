---- MODULE MemoryNews ----
\* models: packages/hobkin/src/cli/prompt-parts.mjs
CONSTANT Versions
VARIABLES current, written, told, pending

\* words: The first prompt contains the current version and no note is outstanding.
Init == \E v \in Versions : current = v /\ written = v /\ told = v /\ pending = "none"
\* words: A memory edit does not rewrite the prompt or acknowledge a note.
Edit == current' \in Versions /\ UNCHANGED <<written,told,pending>>
\* code: packages/hobkin/src/cli/prompt-parts.mjs:75
\* words: A new note records the memory version it describes.
Offer == pending = "none" /\ current # told /\ pending' = current /\ UNCHANGED <<current,written,told>>
\* words: A message not taken discards the offer but does not acknowledge it.
Reject == pending # "none" /\ pending' = "none" /\ UNCHANGED <<current,written,told>>
\* words: When the message is taken only the version it carried is acknowledged.
Accept == pending # "none" /\ told' = pending /\ pending' = "none" /\ UNCHANGED <<current,written>>
\* words: Rewriting the prompt takes a fresh snapshot instead of sending a note.
Renew == pending = "none" /\ written' = current /\ told' = current /\ UNCHANGED <<current,pending>>
Next == Edit \/ Offer \/ Reject \/ Accept \/ Renew
\* words: All remembered versions came from the bounded version collection.
TypeOK == /\ current \in Versions /\ written \in Versions /\ told \in Versions
          /\ pending \in Versions \cup {"none"}
THEOREM InitiallyTyped == Init => TypeOK
BY DEF Init, TypeOK
THEOREM Typed == TypeOK /\ Next => TypeOK'
BY DEF TypeOK, Next, Edit, Offer, Reject, Accept, Renew
THEOREM NotTaken == (Edit \/ Offer \/ Reject) => UNCHANGED <<written,told>>
BY DEF Edit, Offer, Reject
THEOREM TakenSnapshot == Accept => told' = pending /\ written' = written
BY DEF Accept
====
