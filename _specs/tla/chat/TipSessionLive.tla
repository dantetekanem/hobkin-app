---- MODULE TipSessionLive ----
\* models: ui/src/features/discovery/session.ts, ui/src/features/discovery/DiscoveryCard.tsx
\* words: One home session spends every observed token whether attention permits a card or not; independent use blocks first display, and a close only ends its own presentation. Two lessons, two occasion keys, distinct batches of up to two tokens; nominal observation ordering is allowed to vary.
EXTENDS Naturals, FiniteSets, Sequences
Lessons == {1,2}
Keys == {1,2}
Tokens == Lessons \X Keys
None == <<0,0>>
Batches == {<<a>> : a \in Tokens} \cup {s \in [1..2 -> Tokens] : s[1] # s[2]}
VARIABLES seen, used, spent, current, quiet, ended
vars == <<seen,used,spent,current,quiet,ended>>
TypeOK == /\ seen \subseteq Lessons /\ used \subseteq Lessons /\ spent \subseteq Tokens
          /\ current \in Tokens \cup {None} /\ quiet \in BOOLEAN /\ ended \in BOOLEAN
Init == /\ seen = {} /\ used = {} /\ spent = {} /\ current = None /\ quiet = TRUE /\ ended = FALSE
Eligible(t) == t \notin spent /\ t[1] \notin seen /\ t[1] \notin used
First(batch) == LET eligible == {i \in 1..Len(batch) : Eligible(batch[i])}
                IN IF eligible = {} THEN None ELSE batch[CHOOSE i \in eligible : \A j \in eligible : i <= j]
\* code: ui/src/features/discovery/session.ts:21
Observe(batch) == /\ spent' = spent \cup {batch[i] : i \in 1..Len(batch)}
                  /\ LET winner == First(batch) IN
                     IF quiet /\ current = None /\ winner # None
                       THEN /\ current' = winner /\ seen' = seen \cup {winner[1]}
                       ELSE UNCHANGED <<seen,current>>
                  /\ UNCHANGED <<used,quiet,ended>>
\* code: ui/src/features/discovery/DiscoveryCard.tsx:42
Attention == /\ quiet' = ~quiet /\ UNCHANGED <<seen,used,spent,current,ended>>
\* code: ui/src/features/discovery/session.ts:34
Practice(l, independent) == /\ (l \notin seen \/ independent) /\ used' = used \cup {l}
                            /\ UNCHANGED <<seen,spent,current,quiet,ended>>
\* code: ui/src/features/discovery/session.ts:38
Close(t) == /\ current = t /\ current' = None /\ ended' = TRUE
            /\ UNCHANGED <<seen,used,spent,quiet>>
Next == \/ \E batch \in Batches : Observe(batch)
        \/ Attention \/ \E l \in Lessons, independent \in BOOLEAN : Practice(l, independent)
        \/ \E t \in Tokens : Close(t)
Spec == Init /\ [][Next]_vars
\* words: A shown card was marked seen and its evidence has been spent; independent use never reopens an already seen lesson.
CardAccounted == current = None \/ (current[1] \in seen /\ current \in spent)
\* words: New cards appear only while quiet and from previously unspent evidence of an unseen and unused lesson.
NewCardAllowed == [][(current' # current /\ current' # None) => (quiet /\ current = None /\ Eligible(current'))]_vars
====
