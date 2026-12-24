----------------------------- MODULE Journal -----------------------------
\* models: integrations/conference-room/journal-domain.ts, integrations/conference-room/journal.ts
\* words: A challenged vote stays private until complete. Approvals are final; revisions preserve the earlier record.
EXTENDS Naturals, FiniteSets, TLAPS

\* A single version through disposition, plus its first direct child, if any.
\* Until linked, observe independent proposals too. Other lineages stutter.
\* nextVersion abstracts the version as 0 (none), 1 (first), or 2 (any later).
\* The seat order determines the two distinct roles outside this projection.
\* Each transition is one committed write; non-motion events stutter here.
CONSTANTS Seats, Author, Challenger
ASSUME Roles == /\ Author \in Seats /\ Challenger \in Seats /\ Author # Challenger
                /\ IsFiniteSet(Seats)
VARIABLES phase, challenged, cast, yes, linked, nextVersion
record == <<phase, challenged, cast, yes>>
lineage == <<linked, nextVersion>>
vars == <<record, lineage>>

TypeOK == /\ phase \in {"open", "voting", "approved", "rejected", "withdrawn", "superseded", "deferred"}
          /\ challenged \in BOOLEAN
          /\ linked \in BOOLEAN /\ nextVersion \in {0, 1, 2}
          /\ cast \subseteq Seats /\ yes \subseteq cast

\* code: integrations/conference-room/journal-domain.ts:161
Init == /\ phase = "open" /\ challenged = FALSE
        /\ cast = {} /\ yes = {}
        /\ linked = FALSE /\ nextVersion = 0

\* code: integrations/conference-room/journal-domain.ts:267
Challenge(s) == /\ phase = "open" /\ s = Challenger
                /\ challenged' = TRUE
                /\ UNCHANGED <<phase, cast, yes, lineage>>

\* code: integrations/conference-room/journal-domain.ts:283
Call == /\ phase = "open" /\ challenged
        /\ phase' = "voting"
        /\ UNCHANGED <<challenged, cast, yes, lineage>>

\* code: integrations/conference-room/journal-domain.ts:292
Passes(votes) == Cardinality(votes) * 3 >= Cardinality(Seats) * 2

\* code: integrations/conference-room/journal-domain.ts:290
Vote(s, approval) ==
  /\ phase = "voting" /\ s \notin cast
  /\ cast' = cast \cup {s}
  /\ yes' = IF approval THEN yes \cup {s} ELSE yes
  /\ phase' = IF cast' # Seats THEN "voting" ELSE IF Passes(yes') THEN "approved" ELSE "rejected"
  /\ UNCHANGED <<challenged, lineage>>

\* code: integrations/conference-room/journal-domain.ts:276
Withdraw(s) == /\ phase = "open" /\ s = Author
               /\ phase' = "withdrawn"
               /\ UNCHANGED <<challenged, cast, yes, lineage>>

\* code: integrations/conference-room/journal-domain.ts:164
Supersede(s) == /\ phase = "open" /\ s = Author
                /\ phase' = "superseded" /\ linked' = TRUE /\ nextVersion' = 2
                /\ UNCHANGED <<challenged, cast, yes>>

\* code: integrations/conference-room/journal-domain.ts:165
Revise == /\ phase \in {"withdrawn", "rejected"} /\ ~linked
          /\ linked' = TRUE /\ nextVersion' = 2
          /\ UNCHANGED record

\* code: integrations/conference-room/journal-domain.ts:161
Independent == /\ phase \notin {"open", "voting"} /\ ~linked
               /\ linked' = FALSE /\ nextVersion' = 1
               /\ UNCHANGED record

\* code: integrations/conference-room/journal-domain.ts:368
Defer == /\ phase \in {"open", "voting"}
         /\ phase' = "deferred"
         /\ UNCHANGED <<challenged, cast, yes, lineage>>

Next == \/ \E s \in Seats : Challenge(s)
        \/ Call
        \/ \E s \in Seats, a \in BOOLEAN : Vote(s, a)
        \/ \E s \in Seats : Withdraw(s)
        \/ \E s \in Seats : Supersede(s)
        \/ Defer
        \/ Revise
        \/ Independent
Spec == Init /\ [][Next]_vars

\* code: integrations/conference-room/journal-domain.ts:76
Visible == IF cast = Seats THEN cast ELSE {}
\* words: No seat can see a ballot until the entire panel has voted and a decision exists.
Secret == Visible # {} => phase \in {"approved", "rejected"}
\* words: The challenger spoke before voting and the threshold decides the result on the last ballot.
Decision == /\ phase \in {"voting", "approved", "rejected"} => challenged
            /\ (phase \in {"approved", "rejected"}) <=> (cast = Seats)
            /\ phase = "approved" => Passes(yes)
            /\ phase = "rejected" => ~Passes(yes)
\* words: An open motion is closed before the next. An approval cannot become a parent, even after another proposal.
Finality == /\ phase \in {"open", "voting"} => nextVersion = 0
            /\ linked <=> (nextVersion = 2)
            /\ linked => phase \in {"rejected", "withdrawn", "superseded"}
            /\ phase = "superseded" => linked
\* words: No later proposal edits a closed motion or its ballots.
Archived == [][phase \notin {"open", "voting"} => UNCHANGED record]_vars
Inv == TypeOK /\ Decision /\ Secret /\ Finality
StopsOnlyWhenClosed == (~ENABLED Next) => phase \notin {"open", "voting"}

LEMMA Base == Init => Inv
  BY Roles, SMT DEF Init, Inv, TypeOK, Decision, Secret, Visible, Finality, record, lineage

LEMMA Preservation == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. ASSUME NEW s \in Seats, Challenge(s) PROVE Inv'
  BY <1>1, SMT DEF Challenge, Inv, TypeOK, Decision, Secret, Visible, Finality, record, lineage
<1>2. CASE Call
  BY <1>2, SMT DEF Call, Inv, TypeOK, Decision, Secret, Visible, Finality, record, lineage
<1>3. ASSUME NEW s \in Seats, NEW a \in BOOLEAN, Vote(s, a) PROVE Inv'
  BY <1>3, SMT DEF Vote, Inv, TypeOK, Decision, Secret, Visible, Finality, record, lineage
<1>4. ASSUME NEW s \in Seats, Withdraw(s) PROVE Inv'
  BY <1>4, SMT DEF Withdraw, Inv, TypeOK, Decision, Secret, Visible, Finality, record, lineage
<1>5. ASSUME NEW s \in Seats, Supersede(s) PROVE Inv'
  BY <1>5, SMT DEF Supersede, Inv, TypeOK, Decision, Secret, Visible, Finality, record, lineage
<1>6. CASE Defer
  BY <1>6, SMT DEF Defer, Inv, TypeOK, Decision, Secret, Visible, Finality, record, lineage
<1>7. CASE Revise
  BY <1>7, SMT DEF Revise, Inv, TypeOK, Decision, Secret, Visible, Finality, record, lineage
<1>8. CASE Independent
  BY <1>8, SMT DEF Independent, Inv, TypeOK, Decision, Secret, Visible, Finality, record, lineage
<1>9. CASE UNCHANGED vars
  BY <1>9, SMT DEF vars, Inv, TypeOK, Decision, Secret, Visible, Finality, record, lineage
<1>10. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, SMT DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY Base, Preservation, PTL DEF Spec

LEMMA ArchiveStep == [Next]_vars => [phase \notin {"open", "voting"} => UNCHANGED record]_vars
  BY SMT DEF Next, Challenge, Call, Vote, Withdraw, Supersede, Defer, Revise, Independent

THEOREM AlwaysArchived == Spec => Archived
  BY ArchiveStep, PTL DEF Spec, Archived
=============================================================================
