---- MODULE ArchiveDeletion ----
\* models: integrations/conference-room/journal.ts
\* models: integrations/conference-room/coordinator.ts
\* models: integrations/conference-room/agent-activity.ts
\* models: integrations/conference-room/window/ConferenceRoom.tsx
\* words: Only the confirmed, released archive disappears. Its activity, audit and inherited copies disappear together.
EXTENDS TLAPS
\* Two distinct UUIDs, even if the titles are identical. Sets index data by
\* originating room, not by text or speaker. "copies" denotes the continued
\* availability of a note from this origin, not a peer's own published work.
\* The host is single-writer. The SQLite transaction and synchronous feed
\* invalidation have no intervening watch. A crash replays only saved rows.
\* Outside Reports and chats are not in the transaction. Terminal states in
\* JournalRoom are immutable. Held includes the writer admission/release gap.
Rooms == {"a","b"}
VARIABLES saved, audit, feed, copies, active, held, target, sent, matching
data == <<saved, audit, feed, copies>>
choice == <<target, sent, matching>>
vars == <<data, active, held, choice>>
TypeOK == /\ saved \subseteq Rooms /\ active \subseteq Rooms /\ held \subseteq Rooms
          /\ target \in Rooms \cup {"none"} /\ sent \in BOOLEAN /\ matching \in BOOLEAN
Consistent == /\ active \subseteq held /\ held \subseteq saved
              /\ saved = audit /\ audit = feed /\ feed = copies
              /\ (target # "none" => target \in saved \ active)
              /\ (sent => target # "none")
Inv == TypeOK /\ Consistent
Empty == /\ target = "none" /\ sent = FALSE /\ matching = FALSE
Clear == /\ target' = "none" /\ sent' = FALSE /\ matching' = FALSE
Init == /\ saved = Rooms /\ audit = Rooms /\ feed = Rooms /\ copies = Rooms
        /\ active = Rooms /\ held = Rooms /\ Empty

\* code: integrations/conference-room/coordinator.ts:213
Finish(r) == /\ r \in active /\ active' = active \ {r}
             /\ UNCHANGED <<held, data, choice>>
\* code: integrations/conference-room/coordinator.ts:200
Release(r) == /\ r \in held \ active /\ held' = held \ {r}
              /\ UNCHANGED <<active, data, choice>>
\* code: integrations/conference-room/window/ConferenceRoom.tsx:29
Ask(r) == /\ Empty /\ r \in saved \ active /\ target' = r
          /\ UNCHANGED <<data, active, held, sent, matching>>
\* A delayed request may not match the persisted revision.
\* code: integrations/conference-room/window/ConferenceRoom.tsx:72
Confirm == /\ target # "none" /\ ~sent /\ sent' = TRUE /\ matching' \in BOOLEAN
           /\ UNCHANGED <<data, active, held, target>>
\* Keep, Escape, rejection (including bad revision), or transaction rollback.
\* code: integrations/conference-room/window/ConferenceRoom.tsx:75
Dismiss == /\ target # "none" /\ Clear
           /\ UNCHANGED <<data, active, held>>
\* code: integrations/conference-room/coordinator.ts:251
\* code: integrations/conference-room/journal.ts:105
\* code: integrations/conference-room/agent-activity.ts:35
Erase == /\ sent /\ matching /\ target \in saved \ held
         /\ saved' = saved \ {target} /\ audit' = audit \ {target}
         /\ feed' = feed \ {target} /\ copies' = copies \ {target}
         /\ Clear /\ UNCHANGED <<active, held>>
Next == \/ \E r \in Rooms : Finish(r) \/ Release(r) \/ Ask(r)
        \/ Confirm \/ Dismiss \/ Erase
Spec == Init /\ [][Next]_vars
Limit == (saved' # saved) => (sent /\ matching /\ target \notin held /\ target \notin active
                               /\ saved' = saved \ {target} /\ UNCHANGED <<active, held>>)
OnlyConfirmed == [][Limit]_vars

THEOREM Safe == Spec => []Inv /\ OnlyConfirmed
<1>1. Init => Inv BY SMT DEF Init, Empty, Inv, TypeOK, Consistent, Rooms
<1>2. Inv /\ [Next]_vars => Inv' /\ Limit
  <2>1. ASSUME NEW r \in Rooms, Inv, Finish(r) PROVE Inv' /\ Limit
    BY <2>1, SMT DEF Inv, TypeOK, Consistent, Finish, Limit, data, choice
  <2>2. ASSUME NEW r \in Rooms, Inv, Release(r) PROVE Inv' /\ Limit
    BY <2>2, SMT DEF Inv, TypeOK, Consistent, Release, Limit, data, choice
  <2>3. ASSUME NEW r \in Rooms, Inv, Ask(r) PROVE Inv' /\ Limit
    BY <2>3, SMT DEF Inv, TypeOK, Consistent, Ask, Limit, Empty, data, Rooms
  <2>4. Inv /\ Confirm => Inv' /\ Limit
    BY SMT DEF Inv, TypeOK, Consistent, Confirm, Limit, data
  <2>5. Inv /\ Dismiss => Inv' /\ Limit
    BY SMT DEF Inv, TypeOK, Consistent, Dismiss, Limit, data, Clear, Rooms
  <2>6. Inv /\ Erase => Inv' /\ Limit
    BY SMT DEF Inv, TypeOK, Consistent, Erase, Limit, Clear, Rooms
  <2>7. Inv /\ UNCHANGED vars => Inv' /\ Limit
    BY SMT DEF Inv, TypeOK, Consistent, vars, data, choice, Limit
  <2>8. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, SMT DEF Next
<1>3. QED BY <1>1, <1>2, PTL DEF Spec, OnlyConfirmed
====
