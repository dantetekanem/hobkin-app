--------------------------- MODULE JournalRoom ---------------------------
\* models: integrations/conference-room/journal-domain.ts, integrations/conference-room/journal.ts
\* words: Private preparation precedes joining; expired rooms freeze and only unanimous goal confirmation can finish a live room.
EXTENDS TLAPS

\* One room. The sets track current milestones, not the full audit trail.
\* Heavy is the set above half their original context window. All joined
\* represents a started clock. Expire abstracts time reaching the deadline,
\* including owner shortening. Journal.tla checks role and ballot details.
\* A proposal made with no pending motion (including a rejected idea's
\* revision) opens normally. Replacing an open motion is one atomic step.
\* Other messages and time edits stutter in this projection. Recovery tracks
\* the last exceptional log category so TLC distinguishes returning states.
CONSTANTS Seats, Heavy
ASSUME Panel == Seats # {} /\ Heavy \subseteq Seats
VARIABLES state, ack, prepared, compacted, ready, joined, motion, done, recovery
preparation == <<ack, prepared, compacted, ready, joined>>
vars == <<state, preparation, motion, done, recovery>>

TypeOK == /\ state \in {"inviting", "stalled", "live", "expired", "completed", "cancelled"}
          /\ ack \subseteq Seats /\ prepared \subseteq Seats /\ compacted \subseteq Heavy
          /\ ready \subseteq Seats /\ joined \subseteq Seats
          /\ motion \in {"none", "open", "amended", "voting"} /\ done \subseteq Seats
          /\ recovery \in {"none", "decline", "guide", "extend", "close"}

\* code: integrations/conference-room/journal-domain.ts:44
Init == /\ state = "inviting" /\ ack = {} /\ prepared = {} /\ compacted = {}
        /\ ready = {} /\ joined = {} /\ motion = "none" /\ done = {} /\ recovery = "none"

\* code: integrations/conference-room/journal-domain.ts:162
Ack(s) == /\ state = "inviting" /\ s \notin ack
          /\ ack' = ack \cup {s}
          /\ UNCHANGED <<state, prepared, compacted, ready, joined, motion, done, recovery>>

\* code: integrations/conference-room/journal-domain.ts:172
Prepare(s) == /\ state = "inviting" /\ s \in ack /\ s \notin prepared
              /\ prepared' = prepared \cup {s}
              /\ UNCHANGED <<state, ack, compacted, ready, joined, motion, done, recovery>>

\* code: integrations/conference-room/journal-domain.ts:176
Compact(s) == /\ state = "inviting" /\ s \in prepared \cap Heavy /\ s \notin compacted
              /\ compacted' = compacted \cup {s}
              /\ UNCHANGED <<state, ack, prepared, ready, joined, motion, done, recovery>>

\* code: integrations/conference-room/journal-domain.ts:181
Ready(s) == /\ state = "inviting" /\ s \in prepared /\ s \notin ready
            /\ (s \notin Heavy \/ s \in compacted)
            /\ ready' = ready \cup {s}
            /\ UNCHANGED <<state, ack, prepared, compacted, joined, motion, done, recovery>>

\* code: integrations/conference-room/journal-domain.ts:185
Join(s) == /\ state = "inviting" /\ ready = Seats /\ s \notin joined
           /\ joined' = joined \cup {s}
           /\ state' = IF joined' = Seats THEN "live" ELSE "inviting"
           /\ UNCHANGED <<ack, prepared, compacted, ready, motion, done, recovery>>

\* code: integrations/conference-room/journal-domain.ts:166
Decline(s) == /\ state = "inviting" /\ s \notin joined
              /\ state' = "stalled" /\ recovery' = "decline"
              /\ ack' = ack \ {s} /\ prepared' = prepared \ {s} /\ ready' = ready \ {s}
              /\ UNCHANGED <<compacted, joined, motion, done>>

\* code: integrations/conference-room/journal-domain.ts:146
Propose == /\ state = "live" /\ motion = "none"
           /\ motion' = "open" /\ done' = {}
           /\ UNCHANGED <<state, preparation, recovery>>

\* code: integrations/conference-room/journal-domain.ts:145
Amend == /\ state = "live" /\ motion \in {"open", "amended"}
         /\ motion' = "amended" /\ done' = {}
         /\ UNCHANGED <<state, preparation, recovery>>

\* code: integrations/conference-room/journal-domain.ts:215
Call == /\ state = "live" /\ motion \in {"open", "amended"}
        /\ motion' = "voting"
        /\ UNCHANGED <<state, preparation, done, recovery>>

\* A decision, withdrawal, or deferral. While stalled only the owner can defer.
\* code: integrations/conference-room/journal-domain.ts:295
CloseMotion == /\ state \in {"live", "stalled"} /\ motion # "none"
               /\ motion' = "none" /\ recovery' = "close"
               /\ UNCHANGED <<state, preparation, done>>

\* code: integrations/conference-room/journal-domain.ts:243
Done(s) == /\ state = "live" /\ motion = "none" /\ s \notin done
           /\ done' = done \cup {s}
           /\ state' = IF done' = Seats THEN "completed" ELSE "live"
           /\ UNCHANGED <<preparation, motion, recovery>>

\* code: integrations/conference-room/journal-domain.ts:317
Stall == /\ state \in {"live", "inviting", "stalled"}
         /\ state' = "stalled"
         /\ UNCHANGED <<preparation, motion, done, recovery>>

\* code: integrations/conference-room/journal-domain.ts:290
Guide == /\ state = "stalled" /\ recovery' = "guide"
         /\ state' = IF joined = Seats THEN "live" ELSE "inviting"
         /\ UNCHANGED <<preparation, motion, done>>

\* code: integrations/conference-room/journal-domain.ts:313
Expire == /\ state \in {"live", "stalled"} /\ joined = Seats
          /\ state' = "expired"
          /\ UNCHANGED <<preparation, motion, done, recovery>>

\* code: integrations/conference-room/journal-domain.ts:273
Extend == /\ state = "expired" /\ recovery' = "extend" /\ state' = "live"
          /\ UNCHANGED <<preparation, motion, done>>

\* code: integrations/conference-room/journal-domain.ts:263
Cancel == /\ state \notin {"completed", "cancelled"}
          /\ state' = "cancelled"
          /\ UNCHANGED <<preparation, motion, done, recovery>>

Next == \/ \E s \in Seats : Ack(s)
        \/ \E s \in Seats : Prepare(s)
        \/ \E s \in Seats : Compact(s)
        \/ \E s \in Seats : Ready(s)
        \/ \E s \in Seats : Join(s)
        \/ \E s \in Seats : Decline(s)
        \/ Propose \/ Amend \/ Call \/ CloseMotion
        \/ \E s \in Seats : Done(s)
        \/ Stall \/ Guide \/ Expire \/ Extend \/ Cancel
Spec == Init /\ [][Next]_vars

\* words: Every joined seat sealed an opening after preparation and any required compaction.
PreparedFirst == /\ joined \subseteq ready /\ ready \subseteq prepared /\ prepared \subseteq ack
                 /\ ready \cap Heavy \subseteq compacted
\* words: Neither the live clock nor any discussion decision can precede the last join.
Barrier == /\ state = "inviting" => joined # Seats
           /\ (state \in {"live", "expired", "completed"} \/ motion # "none" \/ done # {}) => joined = Seats
\* words: All seats confirmed the goal on the same agenda, with no unresolved proposal.
Consensus == /\ motion # "none" => done = {}
             /\ (state = "completed") <=> (done = Seats)
\* words: A vote cannot be replaced with an open proposal before it closes.
VotingLock == [][motion = "voting" => motion' \in {"voting", "none"}]_vars
Inv == TypeOK /\ PreparedFirst /\ Barrier /\ Consensus
StopsOnlyAtEnd == (~ENABLED Next) => state \in {"cancelled", "completed"}
Frozen == [][state = "expired" => (Extend \/ Cancel)]_vars
Terminal == [][(state \in {"cancelled", "completed"}) => (UNCHANGED vars)]_vars

LEMMA Base == Init => Inv
  BY Panel, SMT DEF Init, Inv, TypeOK, PreparedFirst, Barrier, Consensus

LEMMA Preservation == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. ASSUME NEW s \in Seats, Ack(s) PROVE Inv'
  BY <1>1, Panel, SMT DEF Ack, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>2. ASSUME NEW s \in Seats, Prepare(s) PROVE Inv'
  BY <1>2, Panel, SMT DEF Prepare, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>3. ASSUME NEW s \in Seats, Compact(s) PROVE Inv'
  BY <1>3, Panel, SMT DEF Compact, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>4. ASSUME NEW s \in Seats, Ready(s) PROVE Inv'
  BY <1>4, Panel, SMT DEF Ready, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>5. ASSUME NEW s \in Seats, Join(s) PROVE Inv'
  BY <1>5, Panel, SMT DEF Join, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>6. ASSUME NEW s \in Seats, Decline(s) PROVE Inv'
  BY <1>6, Panel, SMT DEF Decline, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>7. CASE Propose
  BY <1>7, Panel, SMT DEF Propose, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>8a. CASE Amend
  BY <1>8a, Panel, SMT DEF Amend, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>8b. CASE Call
  BY <1>8b, Panel, SMT DEF Call, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>8. CASE CloseMotion
  BY <1>8, Panel, SMT DEF CloseMotion, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>9. ASSUME NEW s \in Seats, Done(s) PROVE Inv'
  BY <1>9, Panel, SMT DEF Done, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>10. CASE Stall
  BY <1>10, Panel, SMT DEF Stall, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>11. CASE Guide
  BY <1>11, Panel, SMT DEF Guide, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>12. CASE Expire
  BY <1>12, Panel, SMT DEF Expire, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>13. CASE Extend
  BY <1>13, Panel, SMT DEF Extend, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>14. CASE Cancel
  BY <1>14, Panel, SMT DEF Cancel, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>15. CASE UNCHANGED vars
  BY <1>15, Panel, SMT DEF vars, preparation, Inv, TypeOK, PreparedFirst, Barrier, Consensus
<1>16. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8a, <1>8b, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, SMT DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY Base, Preservation, PTL DEF Spec

LEMMA VotingStep == [Next]_vars => [motion = "voting" => motion' \in {"voting", "none"}]_vars
  BY SMT DEF Next, Ack, Prepare, Compact, Ready, Join, Decline, Propose, Amend,
    Call, CloseMotion, Done, Stall, Guide, Expire, Extend, Cancel

THEOREM AlwaysVotingLock == Spec => VotingLock
  BY VotingStep, PTL DEF Spec, VotingLock
=============================================================================
