---- MODULE RemoteListSync ----
\* models: _specs/102-remote-messaging/spec.md, ../hobkin-ios/_specs/002-messaging/spec.md (pre-implementation design)
\* words: The phone follows a list on the Mac over a connection that drops. It never shows what the Mac did not have and never goes back to an older copy.
EXTENDS Naturals, TLAPS
CONSTANTS Window, Torn, MaxVersion, MaxSession, MaxOpen, MaxSent
ASSUME ConstantsOK == Window \in Nat /\ Window >= 1 /\ Torn \notin Nat

\* One list, and Window is 8 in the code. A version is one state of the Mac's list, and
\* a later state has a higher number. A frame is a whole patch: it turns the copy it was
\* made for (base) into the Mac's version, and any other copy into Torn, which the Mac
\* never had. asks and frames hold what is still on its way, by its number, so the next
\* number is the next to arrive.
\* opened is the phone's newest open of this list, follows the newest one the Mac heard, and base
\* the version the Mac counts on the phone having.
\* Left out: frames of other lists and the parts of a patch before its last. They share the
\* count and the window and are acknowledged, so they can only hold this list back.
\* Not covered: time, and a long load, whose first patches show the newest part of a
\* version before the rest of it.
VARIABLES version, copy, session, up, opened, asks, follows, base, frames, sent, arrived, acked
asking == <<opened, asks, follows, base>>
pushing == <<frames, sent, arrived, acked>>
vars == <<version, copy, session, up, asking, pushing>>

\* words: A patch on its way: its session, its open, the copy it was made for and the version it brings.
Frame == [session : Nat, open : Nat, base : Nat, version : Nat]
NoAsks == [k \in 1..0 |-> 0]
NoFrames == [n \in 1..0 |-> [session |-> 0, open |-> 0, base |-> 0, version |-> 0]]

TypeOK ==
  /\ version \in Nat /\ copy \in Nat \cup {Torn} /\ session \in Nat /\ up \in BOOLEAN
  /\ opened \in Nat /\ follows \in Nat /\ base \in Nat
  /\ asks \in [(follows + 1)..opened -> Nat]
  /\ sent \in Nat /\ arrived \in Nat /\ acked \in Nat
  /\ frames \in [(arrived + 1)..sent -> Frame]

Init ==
  /\ version = 0 /\ copy = 0 /\ session = 0 /\ up = FALSE
  /\ opened = 0 /\ asks = NoAsks /\ follows = 0 /\ base = 0
  /\ frames = NoFrames /\ sent = 0 /\ arrived = 0 /\ acked = 0

\* code: _specs/102-remote-messaging/spec.md:23
\* words: The list on the Mac changes, connected or not.
Change ==
  /\ version' = version + 1
  /\ UNCHANGED <<copy, session, up, asking, pushing>>

\* code: _specs/102-remote-messaging/spec.md:20
\* words: A new session starts, and both sides count from zero in it.
Connect ==
  /\ ~up /\ up' = TRUE /\ session' = session + 1
  /\ UNCHANGED <<version, copy, asking, pushing>>

\* code: _specs/102-remote-messaging/spec.md:20
\* words: The connection drops, the app is closed or the Mac's host restarts. Everything on its way is lost. The phone's copy stays, since it is in a file.
Drop ==
  /\ up /\ up' = FALSE
  /\ opened' = 0 /\ asks' = NoAsks /\ follows' = 0 /\ base' = 0
  /\ frames' = NoFrames /\ sent' = 0 /\ arrived' = 0 /\ acked' = 0
  /\ UNCHANGED <<version, copy, session>>

\* code: _specs/102-remote-messaging/spec.md:26
\* words: The phone opens the list, for the first time in this session or again, and says what it has.
Open ==
  /\ up /\ opened' = opened + 1
  /\ asks' = [k \in (follows + 1)..(opened + 1) |-> IF k <= opened THEN asks[k] ELSE copy]
  /\ UNCHANGED <<version, copy, session, up, follows, base, pushing>>

\* code: _specs/102-remote-messaging/spec.md:26
\* words: The next open reaches the Mac, which starts the list over from what the phone said it has.
HearOpen ==
  /\ follows < opened /\ follows' = follows + 1
  /\ base' = asks[follows + 1]
  /\ asks' = [k \in (follows + 2)..opened |-> asks[k]]
  /\ UNCHANGED <<version, copy, session, up, opened, pushing>>

\* code: _specs/102-remote-messaging/spec.md:42
\* words: The Mac sends its list as it is now, for the open it follows, while fewer than Window frames are unacknowledged. It may do so with nothing new, as the answer to an open.
Push ==
  /\ follows > 0 /\ sent < acked + Window
  /\ sent' = sent + 1 /\ base' = version
  /\ frames' = [n \in (arrived + 1)..(sent + 1) |->
       IF n <= sent THEN frames[n]
       ELSE [session |-> session, open |-> follows, base |-> base, version |-> version]]
  /\ UNCHANGED <<version, copy, session, up, opened, asks, follows, arrived, acked>>

\* words: The frame that arrives next.
Arriving == frames[arrived + 1]
\* words: A frame counts only in the session it was sent in and for the phone's newest open.
Current(f) == f.session = session /\ f.open = opened
\* words: A patch fits the copy it was made for and no other.
Patched(f) == IF f.base = copy THEN f.version ELSE Torn
Receive ==
  /\ arrived < sent /\ arrived' = arrived + 1
  /\ frames' = [n \in (arrived + 2)..sent |-> frames[n]]
  /\ UNCHANGED <<version, session, up, asking, sent, acked>>

\* code: _specs/102-remote-messaging/spec.md:35
\* words: A frame for the newest open arrives, and the phone changes its copy by it.
Apply == Receive /\ Current(Arriving) /\ copy' = Patched(Arriving)

\* code: _specs/102-remote-messaging/spec.md:28
\* words: Any other frame arrives. The phone acknowledges it like every frame and leaves its copy alone.
Skip == Receive /\ ~Current(Arriving) /\ UNCHANGED copy

\* code: _specs/102-remote-messaging/spec.md:28
\* words: An acknowledgement reaches the Mac: every frame up to n has arrived, applied or not.
HearAck ==
  \E n \in (acked + 1)..arrived :
    /\ acked' = n
    /\ UNCHANGED <<version, copy, session, up, asking, frames, sent, arrived>>

Next ==
  \/ Change \/ Connect \/ Drop \/ Open \/ HearOpen
  \/ Push \/ Apply \/ Skip \/ HearAck

\* words: What must happen in the end if it stays possible: connecting, the first open, sending news, and everything on its way.
Fair ==
  /\ WF_vars(Connect) /\ WF_vars(opened = 0 /\ Open) /\ WF_vars(HearOpen)
  /\ WF_vars(version # base /\ Push)
  /\ WF_vars(Apply) /\ WF_vars(Skip) /\ WF_vars(HearAck)
Spec == Init /\ [][Next]_vars /\ Fair

\* words: How far TLC looks. The proof has no such limits.
SmallWorld ==
  /\ version <= MaxVersion /\ session <= MaxSession
  /\ opened <= MaxOpen /\ sent <= MaxSent

\* words: The phone never shows a version the Mac did not have.
ShownWasThere == copy \in 0..version

\* words: The Mac never has more than Window frames unacknowledged.
Paced == acked <= arrived /\ arrived <= sent /\ sent <= acked + Window

\* words: The Mac follows no open the phone did not make and counts on nothing newer than its list. Without a session nothing is open or on its way.
SessionOwns ==
  /\ follows <= opened /\ base <= version
  /\ ~up => opened = 0 /\ sent = 0

\* words: An open still on its way says what the phone shows now.
AsksAreTrue == \A k \in (follows + 1)..opened : asks[k] = copy

\* words: Every frame on its way is of this session, brings a version the Mac had, and is for an open the Mac heard, never an earlier one than the frame before it.
FramesInOrder ==
  \A n \in (arrived + 1)..sent :
    /\ frames[n].session = session /\ frames[n].open >= 1 /\ frames[n].open <= follows
    /\ frames[n].base <= frames[n].version /\ frames[n].version <= version
    /\ \A l \in (arrived + 1)..n : frames[l].open <= frames[n].open

\* words: What the phone will show once every frame before number n has arrived.
Before(n) ==
  IF n > arrived + 1 /\ frames[n - 1].open = opened THEN frames[n - 1].version ELSE copy

\* words: Each patch for the newest open is made for exactly the copy it will meet, and so is the next one the Mac makes.
PatchesFit ==
  /\ \A n \in (arrived + 1)..sent : frames[n].open = opened => frames[n].base = Before(n)
  /\ opened > 0 /\ follows = opened => base = Before(sent + 1)

Inv ==
  /\ TypeOK /\ ShownWasThere /\ Paced /\ SessionOwns
  /\ AsksAreTrue /\ FramesInOrder /\ PatchesFit

\* These two say what a step may do to the phone's copy, on their own and not by
\* the names of the rules above, so a broken rule cannot hide behind itself.
ForwardStep == copy' >= copy
CurrentStep ==
  copy' # copy =>
    /\ arrived < sent /\ copy' = frames[arrived + 1].version
    /\ frames[arrived + 1].session = session /\ frames[arrived + 1].open = opened
\* words: The phone's copy never goes back to an older version.
NeverBack == [][ForwardStep]_vars
\* words: No frame of an earlier session or an earlier open ever changes the phone's copy.
OnlyCurrent == [][CurrentStep]_vars

\* Checked by TLC, not proved.
Quiet == ~(Change \/ Drop \/ (opened > 0 /\ Open))
\* words: Once nothing changes, drops or is opened again, the phone ends up on the Mac's version and stays there.
CatchesUp == <>[][Quiet]_vars => <>[](copy = version)

LEMMA Initially == Init => Inv
  BY ConstantsOK, SMT DEF Init, NoAsks, NoFrames, Inv, TypeOK, Frame, ShownWasThere, Paced,
     SessionOwns, AsksAreTrue, FramesInOrder, PatchesFit, Before

LEMMA Inductive == Inv /\ [Next]_vars => Inv' /\ ForwardStep /\ CurrentStep
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ ForwardStep /\ CurrentStep
  OBVIOUS
<1> USE ConstantsOK DEF Inv, TypeOK, Frame, ShownWasThere, Paced, SessionOwns, AsksAreTrue,
     FramesInOrder, PatchesFit, Before, ForwardStep, CurrentStep, asking, pushing
<1>1. CASE Change
  BY <1>1, SMTT(30) DEF Change
<1>2. CASE Connect
  BY <1>2, SMTT(30) DEF Connect
<1>3. CASE Drop
  BY <1>3, SMTT(30) DEF Drop, NoAsks, NoFrames
<1>4. CASE Open
  BY <1>4, SMTT(30) DEF Open
<1>5. CASE HearOpen
  BY <1>5, SMTT(30) DEF HearOpen
<1>6. CASE Push
  BY <1>6, SMTT(30) DEF Push
<1>7. CASE Apply
  BY <1>7, SMTT(30) DEF Apply, Receive, Arriving, Current, Patched
<1>8. CASE Skip
  BY <1>8, SMTT(30) DEF Skip, Receive, Arriving, Current
<1>9. CASE HearAck
  BY <1>9, SMTT(30) DEF HearAck
<1>10. CASE UNCHANGED vars
  BY <1>10, SMTT(30) DEF vars
<1>11. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY Initially, Inductive, PTL DEF Spec

THEOREM PhoneFollows == Spec => [](ShownWasThere /\ Paced) /\ NeverBack /\ OnlyCurrent
<1>1. Inv => ShownWasThere /\ Paced
  BY DEF Inv
<1>2. QED
  BY <1>1, AlwaysInv, Inductive, PTL DEF Spec, NeverBack, OnlyCurrent
====
