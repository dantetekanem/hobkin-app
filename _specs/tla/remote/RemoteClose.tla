---- MODULE RemoteClose ----
\* models: host/src/remote/closing.ts, packages/hobkin/src/cli/hobkins.mjs, ../hobkin-ios/Sources/HobkinRemoteCore/ClosingAgents.swift
\* words: An agent at work is closed from the phone only after the user was told what that cuts off and said yes. Each time the user asks closes it once at most, and nothing asked over one connection closes anything once there is the next.
EXTENDS Naturals, TLAPS
CONSTANTS MaxAsked, MaxOpened

\* One agent: each has requests and answers of its own.
\* On the Mac, agent is what it does, and opened how often it came back from History.
\* On the phone, row is what the list last said of it, and says what stands there: nothing, the question
\* whether to close it although that cuts something off, or that it is closing. asked counts the requests, and
\* yes the times the user said yes to that question.
\* A request is <<n, stops>>: the n-th, and whether the agent may be at work. An answer is <<n, what>>.
\* late is a request the phone has given up with its connection, while the Mac may not have noticed that yet.
\* closed and stopped count what the requests did: closed it, and closed it at work.
VARIABLES agent, opened, row, says, asked, yes, up, requests, late, answers, closed, stopped
mac == <<agent, opened>>
phone == <<row, says, asked, yes>>
wire == <<up, requests, late, answers>>
done == <<closed, stopped>>
vars == <<mac, phone, wire, done>>

States == {"waiting", "working", "closed"}

TypeOK ==
  /\ agent \in States /\ row \in States /\ opened \in Nat
  /\ says \in {"nothing", "question", "closing"}
  /\ asked \in Nat /\ yes \in Nat /\ closed \in Nat /\ stopped \in Nat
  /\ up \in BOOLEAN
  /\ requests \subseteq Nat \X BOOLEAN /\ late \subseteq Nat \X BOOLEAN
  /\ answers \subseteq Nat \X {"closed", "working", "failed"}

Init ==
  /\ agent = "waiting" /\ row = "waiting" /\ opened = 0
  /\ says = "nothing" /\ asked = 0 /\ yes = 0 /\ closed = 0 /\ stopped = 0
  /\ up = FALSE /\ requests = {} /\ late = {} /\ answers = {}

\* words: The agent begins a turn, for whatever reason, also while the phone still shows it at rest.
Begin == agent = "waiting" /\ agent' = "working" /\ UNCHANGED <<opened, phone, wire, done>>
Finish == agent = "working" /\ agent' = "waiting" /\ UNCHANGED <<opened, phone, wire, done>>

\* words: The user closes it on the Mac.
CloseHere == agent # "closed" /\ agent' = "closed" /\ UNCHANGED <<opened, phone, wire, done>>

\* code: host/src/remote/closing.ts:59
\* words: It is opened again from History, on the phone or on the Mac.
Reopen ==
  /\ agent = "closed" /\ agent' = "waiting" /\ opened' = opened + 1
  /\ UNCHANGED <<phone, wire, done>>

\* code: host/src/remote/leases.ts:76
\* words: The phone has a connection again. The Mac takes only one at a time, so the one before is over by then, and what came over it ends nothing any more.
Connect == ~up /\ up' = TRUE /\ late' = {} /\ UNCHANGED <<requests, answers, mac, phone, done>>

\* code: ../hobkin-ios/Sources/HobkinRemoteCore/ClosingAgents.swift:59
\* words: The connection is lost. The phone never asks again by itself, and stops saying that the agent is closing. What it asked for may still reach the Mac.
Drop ==
  /\ up /\ up' = FALSE /\ requests' = {} /\ late' = requests /\ answers' = {}
  /\ says' = IF says = "closing" THEN "nothing" ELSE says
  /\ UNCHANGED <<row, asked, yes, mac, done>>

\* words: The phone gets the list of the agents, which may be older than what the Mac does by now.
HearList == up /\ row' = agent /\ UNCHANGED <<says, asked, yes, wire, mac, done>>

Ask(stops) ==
  /\ asked' = asked + 1 /\ says' = "closing"
  /\ requests' = requests \cup {<<asked + 1, stops>>} /\ UNCHANGED late

\* code: ../hobkin-ios/Sources/HobkinRemoteCore/ClosingAgents.swift:33
\* words: The user closes an agent that does nothing, as far as the phone knows. The request says that it must not be at work.
Close ==
  /\ up /\ says = "nothing" /\ row = "waiting" /\ Ask(FALSE)
  /\ UNCHANGED <<row, yes, up, answers, mac, done>>

\* code: ../hobkin-ios/Sources/HobkinRemoteCore/ClosingAgents.swift:34
\* words: The user wants to close one that works, as far as the phone knows, or one that has not got their last message. The phone says so and asks.
Question ==
  /\ says = "nothing" /\ row # "closed" /\ says' = "question"
  /\ UNCHANGED <<row, asked, yes, wire, mac, done>>

\* code: ../hobkin-ios/Sources/HobkinRemoteCore/ClosingAgents.swift:43
\* words: The user keeps it.
No == says = "question" /\ says' = "nothing" /\ UNCHANGED <<row, asked, yes, wire, mac, done>>

\* code: ../hobkin-ios/Sources/HobkinRemoteCore/ClosingAgents.swift:38
\* words: The user closes it all the same.
Yes ==
  /\ up /\ says = "question" /\ yes' = yes + 1 /\ Ask(TRUE)
  /\ UNCHANGED <<row, up, answers, mac, done>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1684
\* words: What a request does. In one step the Mac looks whether the agent works and closes it. One that works stays as it is when the user does not know that. One that is closed already counts as closed.
Do(q) ==
  IF agent = "working" /\ ~q[2]
  THEN UNCHANGED <<agent, done>>
  ELSE /\ agent' = "closed"
       /\ closed' = IF agent = "closed" THEN closed ELSE closed + 1
       /\ stopped' = IF agent = "working" THEN stopped + 1 ELSE stopped

\* code: host/src/remote/closing.ts:47
\* words: The Mac takes a request and answers it.
Take ==
  \E q \in requests :
    /\ requests' = requests \ {q} /\ Do(q)
    /\ answers' = answers \cup {<<q[1], IF agent = "working" /\ ~q[2] THEN "working" ELSE "closed">>}
    /\ UNCHANGED <<opened, phone, up, late>>

\* code: host/src/remote/closing.ts:50
\* words: The Mac cannot close it. It stays as it is, and the phone is told.
Refuse ==
  \E q \in requests :
    /\ requests' = requests \ {q} /\ answers' = answers \cup {<<q[1], "failed">>}
    /\ UNCHANGED <<mac, phone, up, late, done>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1682
\* words: The Mac takes one whose connection the phone has lost, for as long as it has not noticed. Nobody hears the answer.
TakeLate ==
  \E q \in late :
    /\ late' = late \ {q} /\ Do(q)
    /\ UNCHANGED <<opened, phone, up, requests, answers>>

\* code: ../hobkin-ios/Sources/HobkinRemoteCore/ClosingAgents.swift:53
\* words: The answer reaches the phone. The agent is closed, or it has begun to work and the phone asks, or the Mac could not close it and the phone says so.
Hear ==
  \E a \in answers :
    /\ answers' = answers \ {a}
    /\ says' = IF a[2] = "working" THEN "question" ELSE "nothing"
    /\ UNCHANGED <<row, asked, yes, up, requests, late, mac, done>>

Next ==
  \/ Begin \/ Finish \/ CloseHere \/ Reopen \/ Connect \/ Drop \/ HearList
  \/ Close \/ Question \/ No \/ Yes \/ Take \/ Refuse \/ TakeLate \/ Hear

Spec == Init /\ [][Next]_vars /\ WF_vars(Take \/ Refuse) /\ WF_vars(Hear)

\* words: How far TLC looks. The proof has no such limits.
SmallWorld == asked <= MaxAsked /\ opened <= MaxOpened

\* words: An agent at work was closed no more often than the user said yes to that question.
OnlyWithYes == stopped <= yes

\* words: What the user asked for closes it once at most.
OnceEach == closed <= asked

\* words: While the phone is connected and does not say that the agent is closing, nothing it ever asked for can still close it.
NothingLater == up /\ says # "closing" => requests = {} /\ late = {}

\* words: One request at a time, or its answer.
OneAtATime ==
  /\ \A q \in requests : q[1] = asked /\ says = "closing" /\ up /\ answers = {} /\ late = {}
  /\ \A q \in late : q[1] = asked /\ ~up /\ requests = {} /\ answers = {}
  /\ \A a \in answers : a[1] = asked /\ says = "closing" /\ up /\ requests = {} /\ late = {}
  /\ \A p, q \in requests : p = q
  /\ \A p, q \in late : p = q
  /\ \A a, b \in answers : a = b

\* words: The request on its way has not closed anything yet, and one that may stop a turn has a yes of its own.
Unused ==
  /\ requests # {} \/ late # {} => closed < asked
  /\ \A q \in requests : q[2] => stopped < yes
  /\ \A q \in late : q[2] => stopped < yes

Inv == TypeOK /\ OnlyWithYes /\ OnceEach /\ NothingLater /\ OneAtATime /\ Unused

StopStep == stopped' # stopped => stopped' = stopped + 1 /\ ((\E q \in requests : q[2]) \/ (\E q \in late : q[2]))
\* words: Only a request with a yes ever stops a turn.
StopsWithYes == [][StopStep]_vars

\* Checked by TLC, not proved.
\* words: As long as the connection stays, the phone does not say for ever that an agent is closing.
Settles == <>[][~Drop]_vars => (says = "closing" ~> says # "closing")

LEMMA Initially == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, States, OnlyWithYes, OnceEach, NothingLater, OneAtATime, Unused

LEMMA Inductive == Inv /\ [Next]_vars => Inv' /\ StopStep
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ StopStep
  OBVIOUS
<1> USE DEF Inv, TypeOK, States, OnlyWithYes, OnceEach, NothingLater, OneAtATime, Unused, StopStep, mac, phone, wire, done
<1>1. CASE Begin
  BY <1>1, SMTT(30) DEF Begin
<1>2. CASE Finish
  BY <1>2, SMTT(30) DEF Finish
<1>3. CASE CloseHere
  BY <1>3, SMTT(30) DEF CloseHere
<1>4. CASE Reopen
  BY <1>4, SMTT(30) DEF Reopen
<1>5. CASE Connect
  BY <1>5, SMTT(30) DEF Connect
<1>6. CASE Drop
  BY <1>6, SMTT(30) DEF Drop
<1>7. CASE HearList
  BY <1>7, SMTT(30) DEF HearList
<1>8. CASE Close
  BY <1>8, SMTT(30) DEF Close, Ask
<1>9. CASE Question
  BY <1>9, SMTT(30) DEF Question
<1>10. CASE No
  BY <1>10, SMTT(30) DEF No
<1>11. CASE Yes
  BY <1>11, SMTT(30) DEF Yes, Ask
<1>12. CASE Take
  BY <1>12, SMTT(30) DEF Take, Do
<1>13. CASE Refuse
  BY <1>13, SMTT(30) DEF Refuse
<1>14. CASE TakeLate
  BY <1>14, SMTT(30) DEF TakeLate, Do
<1>15. CASE Hear
  BY <1>15, SMTT(30) DEF Hear
<1>16. CASE UNCHANGED vars
  BY <1>16, SMTT(30) DEF vars
<1>17. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY Initially, Inductive, PTL DEF Spec

THEOREM ClosesAsAsked == Spec => [](OnlyWithYes /\ OnceEach /\ NothingLater) /\ StopsWithYes
<1>1. Inv => OnlyWithYes /\ OnceEach /\ NothingLater
  BY DEF Inv
<1>2. QED
  BY <1>1, AlwaysInv, Inductive, PTL DEF Spec, StopsWithYes
====
