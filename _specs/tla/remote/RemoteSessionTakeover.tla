---- MODULE RemoteSessionTakeover ----
\* models: host/src/remote/relay.ts, ../hobkin-api/_specs/001-remote-voice-relay/protocol.md
\* words: The Mac holds at most one phone session. The newest good hello takes it over at once, and a bad or a late one changes nothing.
EXTENDS Naturals, TLAPS
CONSTANTS Ids, MaxEpoch, None

\* A hello opens a session or brings new keys for the live one. It holds the session's id, the epoch
\* of its keys, counted from 1, and signed says whether the phone's signature on it is good.
\* Anybody on the way can send an old hello again or make one up.
\* used, live, opening and generation are the Mac's. opening holds every hello it still works
\* on, each with the number its counter had. The code waits several times while it opens one and
\* looks at the counter after each wait. Here that is one wait.
\* newest and taken only record what happened, for the rules: the last hello the Mac took, or None
\* once it lost that session, and the ids of all sessions it took a hello of.
\* Left out, since RemoteVoiceAuthority has them: another phone, whose hello is refused while this
\* one has the Mac, and a voice call on the Mac itself.
\* Not covered: the code keeps used in memory and holds the last 4,096 ids. A hello from before a
\* restart, or from that many sessions ago, counts as new. Sent again, it ends the live session, but
\* only the phone has the keys to use the one it opens.
VARIABLES used, live, opening, generation, newest, taken
mac == <<used, live, opening, generation>>
vars == <<mac, newest, taken>>

Hellos == [id : Ids, epoch : 1..MaxEpoch, signed : BOOLEAN]
ASSUME ConstantsOK == MaxEpoch \in Nat /\ None \notin Hellos

TypeOK ==
  /\ used \subseteq Ids /\ live \subseteq Hellos /\ generation \in Nat
  /\ opening \subseteq [hello : Hellos, number : Nat]
  /\ newest \in Hellos \cup {None} /\ taken \subseteq Ids

Init ==
  /\ used = {} /\ live = {} /\ opening = {} /\ generation = 0
  /\ newest = None /\ taken = {}

\* words: The Mac is still opening the newest hello.
Busy == \E o \in opening : o.number = generation

\* words: How the Mac tells a new session: a good signature, the first epoch and an id it does not remember.
IsNew(h) == h.signed /\ h.epoch = 1 /\ h.id \notin used
\* words: How the Mac tells new keys for the live session: a good signature and the next epoch, with no hello being opened.
IsRekey(h) == h.signed /\ ~Busy /\ \E s \in live : h.id = s.id /\ h.epoch = s.epoch + 1

\* words: The Mac starts to open a hello, which gets the number the counter has now.
Open(h) ==
  /\ opening' = opening \cup {[hello |-> h, number |-> generation']}
  /\ newest' = h /\ taken' = taken \cup {h.id}

\* code: host/src/remote/relay.ts:315
\* words: A new session takes the Mac over. What was live or being opened is over at once, and the id is used up from here on, also if it never goes live.
New(h) ==
  /\ IsNew(h) /\ generation' = generation + 1 /\ Open(h)
  /\ used' = used \cup {h.id} /\ live' = {}

\* code: host/src/remote/relay.ts:334
\* words: The live session gets new keys. Its old ones stay until those are there.
Rekey(h) ==
  /\ IsRekey(h) /\ UNCHANGED <<used, live, generation>>
  /\ Open(h)

\* code: host/src/remote/relay.ts:309
\* words: The Mac ignores every other hello: a bad signature, an id that was used before, an epoch out of turn.
Bad(h) ==
  /\ ~IsNew(h) /\ ~IsRekey(h)
  /\ UNCHANGED vars

\* code: host/src/remote/relay.ts:903
\* words: The Mac has opened a hello and its counter has not moved since, so the session is live. Its old keys, if it had any, end in the same step.
GoLive ==
  \E o \in opening :
    /\ o.number = generation
    /\ opening' = opening \ {o}
    /\ live' = {s \in live : s.id # o.hello.id} \cup {o.hello}
    /\ UNCHANGED <<used, generation, newest, taken>>

\* code: host/src/remote/relay.ts:337
\* words: The work on an earlier hello ends, well or badly, after the counter moved on. Nothing comes of it.
Late ==
  \E o \in opening :
    /\ o.number # generation
    /\ opening' = opening \ {o}
    /\ UNCHANGED <<used, live, generation, newest, taken>>

\* code: host/src/remote/relay.ts:278
\* words: The connection is lost, the phone is unpaired, or the newest hello could not be opened. Nothing is live any more.
Lose ==
  /\ live # {} \/ Busy
  /\ live' = {} /\ generation' = generation + 1 /\ newest' = None
  /\ UNCHANGED <<used, opening, taken>>

Next ==
  \/ \E h \in Hellos : New(h)
  \/ \E h \in Hellos : Rekey(h)
  \/ \E h \in Hellos : Bad(h)
  \/ GoLive \/ Late \/ Lose
\* words: Opening a hello ends at some point, unless the counter moves first.
Fair == WF_vars(GoLive)
Spec == Init /\ [][Next]_vars /\ Fair

\* words: At most one session is live.
OneSession == \A a, b \in live : a = b

\* words: The live session is the one of the newest hello the Mac took. Only while its new keys are being made is it an epoch behind.
LiveIsNewest ==
  \A s \in live : IF Busy THEN s.id = newest.id /\ newest.epoch = s.epoch + 1 ELSE s = newest

\* words: What a good hello is, told by what happened and not by what the Mac remembers: the first one of a session, or the next epoch of the live one.
Good(h) ==
  /\ h.signed
  /\ \/ h.epoch = 1 /\ h.id \notin taken
     \/ newest \in live /\ h.id = newest.id /\ h.epoch = newest.epoch + 1

\* words: The Mac takes every good hello, also while it opens an earlier one, and no other.
TakesTheGood == \A h \in Hellos : Good(h) <=> IsNew(h) \/ IsRekey(h)

\* words: The Mac remembers every session it took a hello of, the newest included.
Remembers == used = taken /\ (newest # None => newest.id \in used)

\* words: Every hello being opened has a number of its own, and only the newest has the counter's.
OwnNumbers ==
  /\ \A o \in opening : o.number <= generation /\ (o.number = generation => o.hello = newest)
  /\ \A o, p \in opening : o.number = p.number => o = p

Inv == TypeOK /\ OneSession /\ LiveIsNewest /\ TakesTheGood /\ Remembers /\ OwnNumbers

BadStep == \A h \in Hellos : (New(h) \/ Rekey(h) \/ Bad(h)) /\ ~Good(h) => UNCHANGED mac
\* words: A bad hello leaves everything as it is, the live session above all.
BadChangesNothing == [][BadStep]_vars

LateStep == \A o \in opening : o.number # generation /\ o \notin opening' => UNCHANGED <<used, live, generation>>
\* words: When the work on an earlier hello ends late, the live session and the counter stay as they are.
LateChangesNothing == [][LateStep]_vars

\* words: A session is over when the Mac took a hello of it, and it is neither live nor being opened.
Over(i) == /\ i \in taken /\ \A s \in live : s.id # i
           /\ ~(Busy /\ newest.id = i)
OverStep == \A i \in Ids : Over(i) => Over(i)'
\* words: Over is for good: no session id is ever live again.
StaysOver == [][OverStep]_vars

\* Checked by TLC, not proved.
\* words: A hello that stays the newest goes live.
GoesLive == \A h \in Hellos : newest = h ~> (h \in live \/ newest # h)

LEMMA Initially == Init => Inv
  BY ConstantsOK, SMT DEF Init, Inv, TypeOK, OneSession, LiveIsNewest, TakesTheGood, Good, IsNew, IsRekey, Busy,
     Remembers, OwnNumbers

LEMMA OnlyGoodCounts == Inv => BadStep
  BY DEF Inv, TakesTheGood, BadStep, New, Rekey, Bad, vars

\* The one hello that has the counter's number after New or Rekey is the one just taken.
LEMMA Opened ==
  ASSUME Inv, NEW h \in Hellos, Open(h), generation' \in Nat,
         generation' = generation + 1 \/ (generation' = generation /\ ~Busy)
  PROVE  /\ newest' = h /\ Busy' /\ OwnNumbers'
         /\ opening' \subseteq [hello : Hellos, number : Nat] /\ opening \subseteq opening'
<1> DEFINE r == [hello |-> h, number |-> generation']
<1>1. /\ r \in [hello : Hellos, number : Nat] /\ r.hello = h /\ r.number = generation'
      /\ opening' = opening \cup {r} /\ newest' = h
  BY DEF Open
<1>2. \A o \in opening : o.number \in Nat /\ o.number < generation'
  BY SMT DEF Inv, TypeOK, OwnNumbers, Busy
<1> HIDE DEF r
<1>3. Busy'
  BY <1>1 DEF Busy
<1>4. OwnNumbers'
  BY <1>1, <1>2, SMTT(30) DEF OwnNumbers, Inv, TypeOK
<1>5. QED
  BY <1>1, <1>3, <1>4 DEF Inv, TypeOK

LEMMA Fields == \A h \in Hellos : h.id \in Ids /\ h.epoch \in Nat /\ h # None
  BY ConstantsOK DEF Hellos

\* New keys are always for the newest hello, which is live.
LEMMA Rekeyed ==
  ASSUME Inv, NEW h \in Hellos, Rekey(h)
  PROVE  /\ live = {newest} /\ newest \in Hellos /\ h.id = newest.id /\ h.epoch = newest.epoch + 1
         /\ h \notin live /\ taken' = taken
<1>1. PICK s \in live : h.id = s.id /\ h.epoch = s.epoch + 1
  BY DEF Rekey, IsRekey
<1>2. s = newest /\ live = {s} /\ s \in Hellos
  BY <1>1, SMT DEF Rekey, IsRekey, Inv, LiveIsNewest, OneSession, TypeOK
<1>3. h # s
  BY <1>1, <1>2, Fields, SMT
<1>4. h.id \in taken
  BY <1>1, <1>2, Fields DEF Inv, Remembers
<1>5. taken' = taken
  BY <1>4 DEF Rekey, Open
<1>6. QED
  BY <1>1, <1>2, <1>3, <1>5

Steps == Inv' /\ LateStep /\ OverStep
LEMMA Inductive == Inv /\ [Next]_vars => Steps
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Steps
  OBVIOUS
<1> USE Fields DEF Steps, Inv, TypeOK, OneSession, LiveIsNewest, TakesTheGood, Good, IsNew, IsRekey,
     Remembers, LateStep, OverStep, Over, mac, vars
<1>1. ASSUME NEW h \in Hellos, New(h) PROVE Steps
  <2>1. /\ Open(h) /\ h.id \notin taken /\ live' = {}
        /\ generation' = generation + 1 /\ generation' \in Nat
    BY <1>1 DEF New
  <2>2. QED
    BY <1>1, <2>1, Opened, SMTT(30) DEF New, Open
<1>2. ASSUME NEW h \in Hellos, Rekey(h) PROVE Steps
  <2>1. Open(h) /\ UNCHANGED <<used, live, generation>> /\ ~Busy
    BY <1>2 DEF Rekey
  <2>2. TypeOK' /\ OneSession' /\ LiveIsNewest' /\ Remembers' /\ OwnNumbers'
    BY <1>2, <2>1, Rekeyed, Opened, SMTT(30)
  <2>3. TakesTheGood'
    BY <1>2, <2>1, Rekeyed, Opened, SMTT(30)
  <2>4. LateStep /\ OverStep
    BY <1>2, <2>1, Rekeyed, Opened, SMTT(30)
  <2>5. QED
    BY <2>2, <2>3, <2>4
<1>3. ASSUME NEW h \in Hellos, Bad(h) PROVE Steps
  BY <1>3, SMTT(30) DEF Bad, Busy, OwnNumbers
<1>4. CASE GoLive
  <2>1. PICK o \in opening :
          /\ o.number = generation /\ opening' = opening \ {o}
          /\ live' = {s \in live : s.id # o.hello.id} \cup {o.hello}
          /\ UNCHANGED <<used, generation, newest, taken>>
    BY <1>4 DEF GoLive
  <2>2. Busy /\ o.hello = newest /\ o.hello \in Hellos
    BY <2>1, SMTT(30) DEF Busy, OwnNumbers
  <2>3. live' = {newest} /\ ~Busy' /\ OwnNumbers'
    BY <2>1, <2>2, SMTT(30) DEF Busy, OwnNumbers
  <2>4. TypeOK' /\ OneSession' /\ LiveIsNewest' /\ Remembers' /\ OwnNumbers'
    BY <2>1, <2>2, <2>3, SMTT(30) DEF OwnNumbers
  <2>5. TakesTheGood'
    BY <2>1, <2>3, SMTT(30)
  <2>6. LateStep /\ OverStep
    BY <2>1, <2>2, <2>3, SMTT(30)
  <2>7. QED
    BY <2>4, <2>5, <2>6
<1>5. CASE Late
  BY <1>5, SMTT(30) DEF Late, Busy, OwnNumbers
<1>6. CASE Lose
  BY <1>6, SMTT(30) DEF Lose, Busy, OwnNumbers
<1>7. CASE UNCHANGED vars
  BY <1>7, SMTT(30) DEF Busy, OwnNumbers
<1>8. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY Initially, Inductive, PTL DEF Spec, Steps

THEOREM Takeover ==
  Spec => [](OneSession /\ LiveIsNewest /\ TakesTheGood) /\ BadChangesNothing /\ LateChangesNothing /\ StaysOver
<1>1. Inv => OneSession /\ LiveIsNewest /\ TakesTheGood
  BY DEF Inv
<1>2. QED
  BY <1>1, AlwaysInv, Inductive, OnlyGoodCounts, PTL
     DEF Spec, Steps, BadChangesNothing, LateChangesNothing, StaysOver
====
