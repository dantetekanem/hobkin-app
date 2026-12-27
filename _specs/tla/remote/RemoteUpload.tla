---- MODULE RemoteUpload ----
\* models: host/src/remote/uploads.ts, ../hobkin-ios/Sources/HobkinRemoteCore/Uploads.swift, ../hobkin-ios/Sources/HobkinRemoteCore/MessagingEngine.swift
\* words: The phone brings a large file to the Mac in pieces. After a lost connection or a restart of the Mac it goes on from what the Mac has. An agent gets a file only when all of it is there and right, and never one that the user took back.
EXTENDS Naturals, TLAPS

\* A file has so many Pieces. The phone sends no more than Window of them ahead of what the Mac said
\* it has, and the Mac says so after every Report of them.
CONSTANTS Pieces, Window, Report
ASSUME ConstantsOK ==
  /\ Pieces \in Nat /\ Window \in Nat /\ Report \in Nat
  /\ Pieces >= 1 /\ Report >= 1 /\ Window >= Report

\* phone says where the phone is with it: away without a connection, asks how much the Mac has,
\* brings the rest, knows that the Mac has it all, hands over the message that goes with it, and over.
\*
\* A connection keeps its order, so numbers say what is on its way in it. To the Mac: asked is the
\* question, then come the pieces from first to before next, and then cancel, the user took the file
\* back, or message. To the phone: verdict is the Mac's last word, and said how many pieces it had
\* then. known is what the phone has heard of that.
\*
\* mac, disk, hand and sound are the Mac's: whether it has the file, how many pieces are on its disk,
\* how many it has taken and not written yet, and whether the disk holds what the phone sent. boot
\* counts the starts of its host. handedAt is the one the phone handed the message to, 0 for none.
\* An agent gets a message once however often it comes, which RemoteOutbox proves.
VARIABLES phone, asked, first, next, cancel, message, verdict, said, known,
          mac, disk, hand, sound, boot, handedAt, given, back, forgot
line == <<asked, first, next, cancel, message, verdict, said, known>>
store == <<mac, disk, hand, sound>>
vars == <<phone, line, store, boot, handedAt, given, back, forgot>>

TypeOK ==
  /\ phone \in {"away", "asks", "brings", "knows", "hands", "over"}
  /\ asked \in BOOLEAN /\ cancel \in BOOLEAN /\ message \in BOOLEAN
  /\ first \in 0..Pieces /\ next \in 0..Pieces /\ said \in 0..Pieces /\ known \in 0..Pieces
  /\ verdict \in {"none", "has", "whole", "broken"}
  /\ mac \in {"nothing", "part", "whole"} /\ disk \in 0..Pieces /\ hand \in 0..Window /\ sound \in BOOLEAN
  /\ boot \in Nat /\ boot >= 1 /\ handedAt \in Nat
  /\ given \in BOOLEAN /\ back \in BOOLEAN /\ forgot \in BOOLEAN

Quiet ==
  /\ asked = FALSE /\ first = 0 /\ next = 0 /\ cancel = FALSE /\ message = FALSE
  /\ verdict = "none" /\ said = 0 /\ known = 0
Init ==
  /\ phone = "away" /\ Quiet
  /\ mac = "nothing" /\ disk = 0 /\ hand = 0 /\ sound = TRUE
  /\ boot = 1 /\ handedAt = 0 /\ given = FALSE /\ back = FALSE /\ forgot = FALSE

\* words: The phone has a connection and asks how much of the file the Mac has. A message that this start of the host may have goes out once more instead.
\* code: ../hobkin-ios/Sources/HobkinRemoteCore/MessagingEngine.swift:276
Connect ==
  /\ phone = "away"
  /\ IF handedAt = boot
       THEN phone' = "hands" /\ message' = TRUE /\ UNCHANGED <<asked, handedAt>>
       ELSE phone' = "asks" /\ asked' = TRUE /\ handedAt' = 0 /\ UNCHANGED message
  /\ UNCHANGED <<first, next, cancel, verdict, said, known, store, boot, given, back, forgot>>

\* words: The Mac answers once all it took before is written and looked at.
\* code: host/src/remote/uploads.ts:135
MacAnswers ==
  /\ asked /\ hand = 0 /\ (mac = "part" => disk < Pieces)
  /\ asked' = FALSE /\ said' = disk
  /\ mac' = IF mac = "nothing" THEN "part" ELSE mac
  /\ verdict' = IF mac = "whole" THEN "whole" ELSE "has"
  /\ UNCHANGED <<phone, first, next, cancel, message, known, disk, hand, sound, boot, handedAt, given, back, forgot>>

\* words: The phone hears how much the Mac has. The first time it begins there, and later it may send that much further.
\* code: ../hobkin-ios/Sources/HobkinRemoteCore/Uploads.swift:154
PhoneHearsHas ==
  /\ verdict = "has"
  /\ \/ /\ phone = "asks" /\ phone' = "brings"
        /\ first' = said /\ next' = said /\ known' = said
     \/ /\ phone = "brings" /\ known < said /\ UNCHANGED <<phone, first, next>>
        /\ known' \in (known + 1)..said
  /\ UNCHANGED <<asked, cancel, message, verdict, said, store, boot, handedAt, given, back, forgot>>

\* words: The phone sends the next piece, while not too many are on their way.
\* code: ../hobkin-ios/Sources/HobkinRemoteCore/Uploads.swift:142
PhoneBrings ==
  /\ phone = "brings" /\ next < Pieces /\ next < known + Window
  /\ next' = next + 1
  /\ UNCHANGED <<phone, asked, first, cancel, message, verdict, said, known, store, boot, handedAt, given, back, forgot>>

\* words: A piece arrives. The Mac takes it, and writes it when its disk is ready.
\* code: host/src/remote/uploads.ts:238
MacTakes ==
  /\ first < next /\ first' = first + 1 /\ hand' = hand + 1
  /\ UNCHANGED <<phone, asked, next, cancel, message, verdict, said, known, mac, disk, sound, boot, handedAt, given, back, forgot>>

\* words: A piece is on the disk. The Mac says how many it has after every few.
\* code: host/src/remote/uploads.ts:77
MacWrites ==
  /\ hand > 0 /\ hand' = hand - 1 /\ disk' = disk + 1
  /\ said' = IF phone = "brings" /\ disk + 1 < Pieces /\ disk + 1 >= said + Report THEN disk + 1 ELSE said
  /\ UNCHANGED <<phone, asked, first, next, cancel, message, verdict, known, mac, sound, boot, handedAt, given, back, forgot>>

\* words: All pieces are there. The Mac holds them against the sum the phone gave it for the file. One that is not right goes away, and the phone starts over.
\* code: host/src/remote/uploads.ts:153
MacChecks ==
  /\ mac = "part" /\ disk = Pieces
  /\ IF sound
       THEN /\ mac' = "whole" /\ UNCHANGED <<disk, sound, said>>
            /\ verdict' = IF phone = "brings" THEN "whole" ELSE verdict
       ELSE /\ mac' = "nothing" /\ disk' = 0 /\ sound' = TRUE
            /\ verdict' = IF phone = "brings" THEN "broken" ELSE verdict
            /\ said' = IF phone = "brings" THEN 0 ELSE said
  /\ UNCHANGED <<phone, asked, first, next, cancel, message, known, hand, boot, handedAt, given, back, forgot>>

\* words: The phone hears that the Mac has all of it.
\* code: ../hobkin-ios/Sources/HobkinRemoteCore/Uploads.swift:156
PhoneHearsWhole ==
  /\ phone \in {"asks", "brings"} /\ verdict = "whole" /\ phone' = "knows"
  /\ UNCHANGED <<line, store, boot, handedAt, given, back, forgot>>

\* words: The phone hears that the file did not come right, and asks anew.
\* code: ../hobkin-ios/Sources/HobkinRemoteCore/Uploads.swift:157
PhoneHearsBroken ==
  /\ phone = "brings" /\ verdict = "broken" /\ phone' = "asks"
  /\ asked' = TRUE /\ verdict' = "none" /\ first' = 0 /\ next' = 0 /\ known' = 0
  /\ UNCHANGED <<cancel, message, said, store, boot, handedAt, given, back, forgot>>

\* words: The Mac has the file, so the message goes out and names it.
\* code: ../hobkin-ios/Sources/HobkinRemoteCore/MessagingEngine.swift:758
PhoneHands ==
  /\ phone = "knows" /\ phone' = "hands" /\ message' = TRUE /\ handedAt' = boot
  /\ UNCHANGED <<asked, first, next, cancel, verdict, said, known, store, boot, given, back, forgot>>

\* words: The message reaches the Mac, and an agent gets it with the file.
\* code: host/src/remote/uploads.ts:107
MacGives ==
  /\ message /\ message' = FALSE /\ given' = TRUE
  /\ UNCHANGED <<phone, asked, first, next, cancel, verdict, said, known, store, boot, handedAt, back, forgot>>

\* words: The phone hears that the agent has it.
\* code: ../hobkin-ios/Sources/HobkinRemoteCore/MessagingEngine.swift:787
PhoneDone ==
  /\ phone = "hands" /\ ~message /\ given /\ phone' = "over"
  /\ UNCHANGED <<line, store, boot, handedAt, given, back, forgot>>

\* words: The user takes the file back before the message has gone out.
\* code: ../hobkin-ios/Sources/HobkinRemoteCore/MessagingEngine.swift:775
TakeBack ==
  /\ phone \in {"away", "asks", "brings", "knows"} /\ handedAt = 0
  /\ back' = TRUE /\ phone' = "over" /\ cancel' = (phone # "away")
  /\ UNCHANGED <<asked, first, next, message, verdict, said, known, store, boot, handedAt, given, forgot>>

\* words: The Mac hears that, after all that was sent before. It keeps the file only if an agent has it from an earlier message.
\* code: host/src/remote/uploads.ts:96
MacForgets ==
  /\ cancel /\ ~asked /\ first = next /\ cancel' = FALSE
  /\ IF given THEN UNCHANGED <<store, forgot>>
     ELSE mac' = "nothing" /\ disk' = 0 /\ hand' = 0 /\ sound' = TRUE /\ forgot' = TRUE
  /\ UNCHANGED <<phone, asked, first, next, message, verdict, said, known, boot, handedAt, given, back>>

\* words: What was on its way is lost, in both directions.
Hush ==
  /\ asked' = FALSE /\ first' = 0 /\ next' = 0 /\ cancel' = FALSE /\ message' = FALSE
  /\ verdict' = "none" /\ said' = 0 /\ known' = 0
  /\ phone' = IF phone = "over" THEN "over" ELSE "away"

\* words: The connection is lost. The Mac still writes what it had taken.
\* code: host/src/remote/uploads.ts:273
Lose == phone # "away" /\ Hush /\ UNCHANGED <<store, boot, handedAt, given, back, forgot>>

\* words: The Mac's host starts again. It finds what is on its disk, which may be less than it wrote, and not all of it right. A file that nobody sent for a day may be gone.
\* code: host/src/remote/uploads.ts:187
Restart ==
  /\ Hush /\ boot' = boot + 1 /\ hand' = 0
  /\ \/ /\ mac = "part" /\ mac' = "part" /\ disk' \in 0..disk /\ sound' \in BOOLEAN
     \/ /\ mac # "part" /\ UNCHANGED <<mac, disk, sound>>
     \/ /\ ~given /\ mac' = "nothing" /\ disk' = 0 /\ sound' = TRUE
  /\ UNCHANGED <<handedAt, given, back, forgot>>

Next ==
  \/ Connect \/ MacAnswers \/ PhoneHearsHas \/ PhoneBrings \/ MacTakes \/ MacWrites \/ MacChecks
  \/ PhoneHearsWhole \/ PhoneHearsBroken \/ PhoneHands \/ MacGives \/ PhoneDone
  \/ TakeBack \/ MacForgets \/ Lose \/ Restart
\* words: Both sides take every step they can. The connection may be lost, the host may start again and the user may take the file back at any time, or never.
Fair ==
  /\ WF_vars(Connect) /\ WF_vars(MacAnswers) /\ WF_vars(PhoneHearsHas) /\ WF_vars(PhoneBrings)
  /\ WF_vars(MacTakes) /\ WF_vars(MacWrites) /\ WF_vars(MacChecks) /\ WF_vars(PhoneHearsWhole)
  /\ WF_vars(PhoneHearsBroken) /\ WF_vars(PhoneHands) /\ WF_vars(MacGives) /\ WF_vars(PhoneDone)
Spec == Init /\ [][Next]_vars /\ Fair

\* words: How far TLC looks. The proof has no such limits.
SmallWorld == boot <= 3

\* words: What the Mac calls whole is all of the file, and right.
WholeIsRight == mac = "whole" => disk = Pieces /\ hand = 0 /\ sound

\* words: An agent has only files that are whole, and they stay.
GivenIsWhole == given => mac = "whole"

\* words: Every piece that arrives is the one the Mac waits for.
InOrder == first < next => mac = "part" /\ first = disk + hand

\* words: There are never more pieces on their way and in the Mac's hands than the window allows.
NeverTooMuch == next + hand <= first + Window

\* words: The Mac has every file that a message names, so it never has to refuse one.
NeverRefused == message => mac = "whole"

\* words: Once the Mac knows that a file was taken back, it keeps nothing of it.
KeepsNothing == forgot => mac = "nothing" /\ disk = 0 /\ hand = 0

BackStep == back => given' = given /\ back'
\* words: A file that was taken back reaches no agent any more.
StaysBack == [][BackStep]_vars

\* Checked by TLC, not proved.
\* words: While the connection holds, the file reaches its agent, unless the user takes it back.
Arrives == []<>(phone = "away" \/ given \/ back)

\* words: What each of them knows at every point.
Knows ==
  /\ mac = "nothing" => disk = 0 /\ hand = 0 /\ sound
  /\ first <= next /\ known <= next /\ disk + hand <= Pieces
  /\ phone = "away" => Quiet
  /\ phone = "asks" =>
       /\ first = next /\ next = 0 /\ known = 0 /\ ~cancel /\ ~message
       /\ IF asked THEN verdict = "none"
          ELSE \/ verdict = "has" /\ mac = "part" /\ hand = 0 /\ said = disk /\ disk < Pieces
               \/ verdict = "whole" /\ mac = "whole"
  /\ phone = "brings" =>
       /\ ~asked /\ ~cancel /\ ~message
       /\ \/ /\ verdict = "has" /\ mac = "part" /\ first = disk + hand
             /\ known <= said /\ said <= disk
          \/ verdict = "whole" /\ mac = "whole" /\ first = Pieces /\ next = Pieces
          \/ verdict = "broken" /\ mac = "nothing" /\ first = Pieces /\ next = Pieces
  /\ phone = "knows" => mac = "whole" /\ first = next /\ ~asked /\ ~cancel /\ ~message
  /\ phone = "hands" => mac = "whole" /\ first = next /\ ~asked /\ ~cancel /\ handedAt = boot
  /\ phone \in {"asks", "brings", "knows"} => handedAt = 0
  /\ phone = "over" => ~message /\ (back \/ given) /\ (asked => first = next)
  /\ back => phone = "over" /\ handedAt = 0
  /\ (asked \/ first < next) /\ phone = "over" => cancel
  /\ cancel => back
  /\ handedAt <= boot /\ (handedAt = boot => mac = "whole")
  /\ forgot => back /\ ~asked /\ first = next /\ ~cancel /\ ~given

Inv ==
  /\ TypeOK /\ WholeIsRight /\ GivenIsWhole /\ InOrder /\ NeverTooMuch /\ NeverRefused /\ KeepsNothing
  /\ Knows

LEMMA Initially == Init => Inv
  BY ConstantsOK, SMT DEF Init, Quiet, Inv, TypeOK, WholeIsRight, GivenIsWhole, InOrder, NeverTooMuch, NeverRefused, KeepsNothing, Knows

LEMMA Checked == Inv /\ MacChecks => Inv' /\ BackStep
<1> SUFFICES ASSUME Inv, MacChecks PROVE Inv' /\ BackStep
  OBVIOUS
<1> USE ConstantsOK DEF Inv, TypeOK, WholeIsRight, GivenIsWhole, InOrder, NeverTooMuch, NeverRefused, KeepsNothing, Knows, Quiet, BackStep
<1>1. /\ mac = "part" /\ disk = Pieces /\ hand = 0 /\ first = next /\ ~given /\ ~message /\ ~forgot
      /\ handedAt < boot /\ phone \in {"away", "asks", "brings", "over"}
      /\ (phone = "asks" => asked) /\ (phone = "brings" => first = Pieces /\ verdict = "has")
  BY SMTT(30) DEF MacChecks
<1>2. CASE sound
  BY <1>1, <1>2, SMTT(60) DEF MacChecks
<1>3. CASE ~sound
  BY <1>1, <1>3, SMTT(60) DEF MacChecks
<1>4. QED
  BY <1>2, <1>3

LEMMA Restarted == Inv /\ Restart => Inv' /\ BackStep
<1> SUFFICES ASSUME Inv, Restart PROVE Inv' /\ BackStep
  OBVIOUS
<1>1. /\ asked' = FALSE /\ first' = 0 /\ next' = 0 /\ cancel' = FALSE /\ message' = FALSE
      /\ verdict' = "none" /\ said' = 0 /\ known' = 0 /\ hand' = 0
      /\ phone' \in {"away", "over"} /\ (phone' = "over" <=> phone = "over")
      /\ boot' = boot + 1 /\ handedAt' = handedAt /\ given' = given /\ back' = back /\ forgot' = forgot
  BY DEF Restart, Hush
<1>2. /\ mac' \in {"nothing", "part", "whole"} /\ disk' \in 0..Pieces /\ sound' \in BOOLEAN
      /\ (mac' = "nothing" => disk' = 0 /\ sound') /\ (mac' = "whole" => disk' = Pieces /\ sound')
      /\ (mac = "nothing" => mac' = "nothing") /\ (given => mac' = "whole")
  BY ConstantsOK, SMTT(30) DEF Restart, Inv, TypeOK, WholeIsRight, GivenIsWhole, Knows
<1>3. /\ boot \in Nat /\ boot >= 1 /\ handedAt \in Nat /\ handedAt <= boot
      /\ given \in BOOLEAN /\ back \in BOOLEAN /\ forgot \in BOOLEAN
      /\ (phone = "over" => back \/ given) /\ (back => phone = "over" /\ handedAt = 0)
      /\ (forgot => back /\ ~given /\ mac = "nothing")
  BY DEF Inv, TypeOK, Knows, KeepsNothing
<1>4. TypeOK' /\ WholeIsRight' /\ GivenIsWhole' /\ InOrder' /\ NeverTooMuch' /\ NeverRefused' /\ KeepsNothing' /\ BackStep
  BY ConstantsOK, <1>1, <1>2, <1>3, SMTT(30) DEF TypeOK, WholeIsRight, GivenIsWhole, InOrder, NeverTooMuch, NeverRefused, KeepsNothing, BackStep
<1>5. Knows'
  BY ConstantsOK, <1>1, <1>2, <1>3, SMTT(30) DEF Knows, Quiet
<1>6. QED
  BY <1>4, <1>5 DEF Inv

LEMMA Inductive == Inv /\ [Next]_vars => Inv' /\ BackStep
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ BackStep
  OBVIOUS
<1> USE ConstantsOK DEF Inv, TypeOK, WholeIsRight, GivenIsWhole, InOrder, NeverTooMuch, NeverRefused, KeepsNothing, Knows, Quiet, BackStep, line, store
<1>1. CASE Connect BY <1>1, SMTT(30) DEF Connect
<1>2. CASE MacAnswers BY <1>2, SMTT(30) DEF MacAnswers
<1>3. CASE PhoneHearsHas BY <1>3, SMTT(30) DEF PhoneHearsHas
<1>4. CASE PhoneBrings BY <1>4, SMTT(30) DEF PhoneBrings
<1>5. CASE MacTakes BY <1>5, SMTT(30) DEF MacTakes
<1>6. CASE MacWrites BY <1>6, SMTT(30) DEF MacWrites
<1>7. CASE MacChecks BY <1>7, Checked
<1>8. CASE PhoneHearsWhole BY <1>8, SMTT(30) DEF PhoneHearsWhole
<1>9. CASE PhoneHearsBroken BY <1>9, SMTT(30) DEF PhoneHearsBroken
<1>10. CASE PhoneHands BY <1>10, SMTT(30) DEF PhoneHands
<1>11. CASE MacGives BY <1>11, SMTT(30) DEF MacGives
<1>12. CASE PhoneDone BY <1>12, SMTT(30) DEF PhoneDone
<1>13. CASE TakeBack BY <1>13, SMTT(30) DEF TakeBack
<1>14. CASE MacForgets BY <1>14, SMTT(30) DEF MacForgets
<1>15. CASE Lose BY <1>15, SMTT(30) DEF Lose, Hush
<1>16. CASE Restart BY <1>16, Restarted
<1>17. CASE UNCHANGED vars BY <1>17, SMTT(30) DEF vars
<1>18. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17 DEF Next

THEOREM Upload ==
  Spec => [](WholeIsRight /\ GivenIsWhole /\ InOrder /\ NeverTooMuch /\ NeverRefused /\ KeepsNothing) /\ StaysBack
<1>1. Inv => WholeIsRight /\ GivenIsWhole /\ InOrder /\ NeverTooMuch /\ NeverRefused /\ KeepsNothing
  BY DEF Inv
<1>2. QED
  BY <1>1, Initially, Inductive, PTL DEF Spec, StaysBack
====
