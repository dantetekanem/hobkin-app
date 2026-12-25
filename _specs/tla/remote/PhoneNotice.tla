---- MODULE PhoneNotice ----
\* models: _specs/104-phone-notifications/spec.md
\* words: An agent's message reaches the user's iPhone only when they are away from the Mac, once, and never after they read it.
EXTENDS Naturals, TLAPS
CONSTANT MaxSaid
ASSUME ConstantsOK == MaxSaid \in Nat

\* One agent, with its messages numbered from 1, and 0 for none. Agents share nothing but the hourly limit.
\* said is its newest message, held the one that waits on the Mac, going the one on its way to Apple, and
\* read the newest one the user had when they last looked at that conversation or wrote to it.
\* phone says that Remote is on and a phone takes messages.
\* taken and fair only record what happened, for the rules: what Apple said yes to, and every message
\* that set out while the user was away, had a phone and had not read it.
\* Not covered: time. A message is dropped after 12 hours, and an agent sends one an hour until it is read.
\* The user may come back in the few milliseconds between the look at the Mac and the request.
\* An answer of Apple can get lost, and then the message goes again under the same name, which the
\* phone shows in the place of the first.
VARIABLES atMac, phone, said, held, going, read, taken, fair
mac == <<said, held, going, read>>
vars == <<atMac, phone, mac, taken, fair>>

TypeOK ==
  /\ atMac \in BOOLEAN /\ phone \in BOOLEAN
  /\ said \in Nat /\ held \in Nat /\ going \in Nat /\ read \in Nat
  /\ taken \subseteq Nat /\ fair \subseteq Nat

Init ==
  /\ atMac = TRUE /\ phone = TRUE
  /\ said = 0 /\ held = 0 /\ going = 0 /\ read = 0
  /\ taken = {} /\ fair = {}

\* words: The user sits down at the Mac, or leaves it.
Move == atMac' = ~atMac /\ UNCHANGED <<phone, mac, taken, fair>>

\* words: Remote is turned on or off, or the phone stops taking messages.
Switch == phone' = ~phone /\ UNCHANGED <<atMac, mac, taken, fair>>

\* code: host/src/remote/notices.ts:89
\* words: The agent says something for the phone. It takes the place of what the agent still had waiting.
Tell ==
  /\ said < MaxSaid /\ said' = said + 1 /\ held' = said + 1
  /\ UNCHANGED <<atMac, phone, going, read, taken, fair>>

\* code: host/src/remote/notices.ts:111
\* words: The user looks at that conversation on the Mac or on the phone, or writes to it.
Read ==
  /\ read' = said /\ held' = 0
  /\ UNCHANGED <<atMac, phone, said, going, taken, fair>>

\* code: host/src/remote/notices.ts:148
\* words: The user is away, so the message sets out. It is out of the file before the request leaves.
Send ==
  /\ held # 0 /\ going = 0 /\ phone /\ ~atMac
  /\ going' = held /\ held' = 0
  /\ fair' = fair \cup IF held > read THEN {held} ELSE {}
  /\ UNCHANGED <<atMac, phone, said, read, taken>>

\* code: host/src/remote/notices.ts:140
\* words: With no phone to take it, a message does not wait for the next one.
Drop ==
  /\ held # 0 /\ ~phone /\ held' = 0
  /\ UNCHANGED <<atMac, phone, said, going, read, taken, fair>>

\* code: host/src/remote/notices.ts:159
\* words: Apple says yes.
Taken ==
  /\ going # 0 /\ taken' = taken \cup {going} /\ going' = 0
  /\ UNCHANGED <<atMac, phone, said, held, read, fair>>

\* code: host/src/remote/notices.ts:161
\* words: Apple cannot be reached or asks to wait. The message waits again, unless a newer one was said or the user read it.
Failed ==
  /\ going # 0 /\ going' = 0
  /\ held' = IF going = said /\ read < going THEN going ELSE held
  /\ UNCHANGED <<atMac, phone, said, read, taken, fair>>

\* code: host/src/remote/notices.ts:162
\* words: Apple says that this phone takes no messages any more.
Gone ==
  /\ going # 0 /\ going' = 0 /\ phone' = FALSE
  /\ UNCHANGED <<atMac, said, held, read, taken, fair>>

\* words: hobkin starts again. What waited is in the file, and what was on its way is not.
Restart == going' = 0 /\ UNCHANGED <<atMac, phone, said, held, read, taken, fair>>

Next == Move \/ Switch \/ Tell \/ Read \/ Send \/ Drop \/ Taken \/ Failed \/ Gone \/ Restart
\* words: hobkin looks again while something waits, and Apple answers in the end.
Fair == WF_vars(Send) /\ WF_vars(Drop) /\ SF_vars(Taken)
Spec == Init /\ [][Next]_vars /\ Fair

\* words: Everything Apple got left while the user was away from the Mac, with Remote on, before they had read it.
OnlyWhenAway == taken \subseteq fair /\ (going # 0 => going \in fair)

\* words: What Apple said yes to never waits or leaves again.
Once == held \notin taken /\ going \notin taken

\* words: A message the user has read does not wait any more, so it never sets out.
NotAfterRead == held # 0 => held > read

\* words: Only the agent's newest message waits, and one on its way is older or the same.
NewestWaits == (held # 0 => held = said) /\ going <= said /\ read <= said /\ (held # 0 /\ going # 0 => going < held)

\* words: Apple only ever got what the agent said.
OnlyWhatWasSaid == \A n \in taken : n >= 1 /\ n <= said

Inv == TypeOK /\ OnlyWhenAway /\ Once /\ NotAfterRead /\ NewestWaits /\ OnlyWhatWasSaid

\* Checked by TLC, not proved.
\* words: Once the user is away for good, with Remote on, nothing keeps waiting on the Mac.
AwayGetsIt == <>[](~atMac /\ phone) => []<>(held = 0)

LEMMA Initially == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, OnlyWhenAway, Once, NotAfterRead, NewestWaits, OnlyWhatWasSaid

LEMMA Inductive == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE ConstantsOK DEF Inv, TypeOK, OnlyWhenAway, Once, NotAfterRead, NewestWaits, OnlyWhatWasSaid, mac
<1>1. CASE Move
  BY <1>1, SMTT(30) DEF Move
<1>2. CASE Switch
  BY <1>2, SMTT(30) DEF Switch
<1>3. CASE Tell
  BY <1>3, SMTT(30) DEF Tell
<1>4. CASE Read
  BY <1>4, SMTT(30) DEF Read
<1>5. CASE Send
  BY <1>5, SMTT(30) DEF Send
<1>6. CASE Drop
  BY <1>6, SMTT(30) DEF Drop
<1>7. CASE Taken
  BY <1>7, SMTT(30) DEF Taken
<1>8. CASE Failed
  BY <1>8, SMTT(30) DEF Failed
<1>9. CASE Gone
  BY <1>9, SMTT(30) DEF Gone
<1>10. CASE Restart
  BY <1>10, SMTT(30) DEF Restart
<1>11. CASE UNCHANGED vars
  BY <1>11, SMTT(30) DEF vars
<1>12. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY Initially, Inductive, PTL DEF Spec

THEOREM Kept == Spec => [](OnlyWhenAway /\ Once /\ NotAfterRead)
<1>1. Inv => OnlyWhenAway /\ Once /\ NotAfterRead
  BY DEF Inv
<1>2. QED
  BY <1>1, AlwaysInv, PTL
====
