---- MODULE RemoteCallLine ----
\* models: host/src/voice/remote-talk.ts, host/src/voice/bridge.ts, host/src/remote/leases.ts, host/src/remote/relay.ts
\* words: A conversation from the phone outlives a lost connection for a short while. The right to do anything on this Mac does not: that takes a live lease of the same phone.
EXTENDS Naturals, TLAPS
CONSTANTS Phones, Grace, Keep, None, Mac

\* The lease is the only authority a phone has here. It ends the moment its connection is lost.
\* The conversation is only memory: hobkin's own session, what was said, the voice service's
\* socket and the sound the phone has not heard yet. This model says when that memory may stay.
\* Not covered: a phone or a Mac that restricts the remote caller, where a conversation ends with
\* its lease as before, and a call that goes straight to Google.
\* paired holds the phones that may connect. holder is who has the lease: a phone, the Mac's own
\* user, or None, and made counts the leases. owner is whose conversation this Mac keeps, talks
\* counts them, on is the number of the lease it is on, 0 while its phone is away, and away counts
\* the time since. called says that the phone opened a call in it, voice that the voice service may be
\* open for it, and work what hobkin does for its last question.
VARIABLES paired, holder, made, owner, talks, on, away, called, voice, work
lease == <<paired, holder, made>>
talk == <<owner, talks, on, away, called, voice, work>>
vars == <<lease, talk>>

ASSUME ConstantsOK ==
  /\ Grace \in Nat /\ Keep \in Nat /\ 0 < Grace /\ Grace < Keep
  /\ None \notin Phones /\ Mac \notin Phones /\ None # Mac

TypeOK ==
  /\ paired \subseteq Phones /\ holder \in Phones \cup {None, Mac} /\ made \in Nat
  /\ owner \in Phones \cup {None} /\ talks \in Nat /\ on \in Nat /\ away \in 0..Keep
  /\ called \in BOOLEAN /\ voice \in BOOLEAN /\ work \in {"none", "thinking", "tool"}

Init ==
  /\ paired = Phones /\ holder = None /\ made = 0
  /\ owner = None /\ talks = 0 /\ on = 0 /\ away = 0
  /\ called = FALSE /\ voice = FALSE /\ work = "none"

\* words: The conversation is over, and so is everything that was done for it.
Forget ==
  /\ owner' = None /\ on' = 0 /\ away' = 0 /\ called' = FALSE /\ voice' = FALSE /\ work' = "none"
  /\ UNCHANGED talks

\* words: The conversation is on a live lease of its own phone.
Attached == on # 0

\* code: host/src/voice/bridge.ts:494
\* words: A paired phone gets the lease. The conversation it lost stays for it to ask for, and that of another phone is over.
Connect(p) ==
  /\ holder = None /\ p \in paired
  /\ holder' = p /\ made' = made + 1 /\ UNCHANGED paired
  /\ IF owner \in {None, p} THEN UNCHANGED talk ELSE Forget

\* code: host/src/voice/bridge.ts:675
\* words: A phone that opens no call, such as one with an older app, gets a new conversation with its first words. One that was kept is over.
Begin ==
  /\ holder \in Phones /\ ~Attached
  /\ owner' = holder /\ talks' = talks + 1 /\ on' = made /\ away' = 0
  /\ called' = FALSE /\ voice' = TRUE /\ work' = "none"
  /\ UNCHANGED lease

\* code: host/src/voice/bridge.ts:813
\* words: The phone opens a call in the conversation its lease already has.
Call ==
  /\ holder \in Phones /\ Attached /\ ~called
  /\ called' = TRUE /\ voice' = TRUE
  /\ UNCHANGED <<lease, owner, talks, on, away, work>>

\* code: host/src/voice/bridge.ts:816
\* words: The phone is back in the call it lost, on a new lease. It is the same conversation.
Return ==
  /\ holder \in Phones /\ owner = holder /\ ~Attached
  /\ on' = made /\ away' = 0 /\ voice' = TRUE
  /\ UNCHANGED <<lease, owner, talks, called, work>>

\* code: host/src/voice/bridge.ts:830
\* words: The phone hangs up, and the voice service is closed. hobkin still finishes what it was asked last, as long as the lease lives. A call that waits for its phone is just over.
HangUp ==
  /\ holder \in Phones /\ owner = holder /\ called
  /\ IF Attached
       THEN /\ called' = FALSE /\ voice' = FALSE
            /\ UNCHANGED <<owner, talks, on, away, work>>
       ELSE Forget
  /\ UNCHANGED lease

\* code: host/src/voice/remote-talk.ts:284
\* words: The voice service cannot be reached, so nobody would answer. The Mac ends the call and tells the phone.
NoAnswer ==
  /\ Attached /\ called
  /\ called' = FALSE /\ voice' = FALSE
  /\ UNCHANGED <<lease, owner, talks, on, away, work>>

\* code: host/src/remote/relay.ts:297
\* words: The phone's connection is lost, and its lease with it. Only a call is kept.
Lose ==
  /\ holder \in Phones /\ holder' = None /\ UNCHANGED <<paired, made>>
  /\ IF Attached /\ called
       THEN /\ on' = 0 /\ away' = 0
            /\ UNCHANGED <<owner, talks, called, voice, work>>
       ELSE IF Attached THEN Forget ELSE UNCHANGED talk

\* code: host/src/voice/remote-talk.ts:422
\* words: The voice service hands over a question. That can also be the one the user asked just before the line was lost.
Ask ==
  /\ voice /\ work = "none" /\ (Attached \/ away < Grace)
  /\ work' = "thinking" /\ UNCHANGED <<lease, owner, talks, on, away, called, voice>>

\* code: host/src/voice/remote-talk.ts:336
\* words: hobkin uses a tool. While the phone is away it waits here instead.
StartTool ==
  /\ work = "thinking" /\ Attached
  /\ work' = "tool" /\ UNCHANGED <<lease, owner, talks, on, away, called, voice>>

\* code: host/src/voice/brain.ts:945
\* words: A tool that was started is done, also when the line was lost in between.
EndTool ==
  /\ work = "tool"
  /\ work' = "thinking" /\ UNCHANGED <<lease, owner, talks, on, away, called, voice>>

\* code: host/src/voice/remote-talk.ts:432
\* words: hobkin has its answer. While the phone is away it is kept.
Answer ==
  /\ work = "thinking"
  /\ work' = "none" /\ UNCHANGED <<lease, owner, talks, on, away, called, voice>>

\* words: Time that passes while the phone is away.
Waiting == owner # None /\ ~Attached

\* code: host/src/voice/bridge.ts:906
\* words: The phone stays away. hobkin's work does not go on past the time its lease had left.
Tick ==
  /\ Waiting /\ away < Keep /\ ~(away = Grace /\ work # "none")
  /\ away' = away + 1 /\ UNCHANGED <<lease, owner, talks, on, called, voice, work>>

\* code: host/src/voice/remote-talk.ts:468
\* words: The lease would have run out by now, so hobkin stops what it does.
StopWork ==
  /\ Waiting /\ away = Grace /\ work # "none"
  /\ work' = "none" /\ UNCHANGED <<lease, owner, talks, on, away, called, voice>>

\* code: host/src/voice/bridge.ts:909
\* words: The phone was away too long. The conversation is over.
GiveUp == Waiting /\ away = Keep /\ Forget /\ UNCHANGED lease

\* code: host/src/remote/leases.ts:109
\* words: The user talks to hobkin on the Mac itself. That takes the lease, and no conversation of a phone is kept beside it.
TakeOver ==
  /\ holder # Mac /\ holder' = Mac /\ made' = made + 1 /\ UNCHANGED paired
  /\ Forget

\* code: host/src/remote/leases.ts:155
\* words: The user is done talking on the Mac.
MacDone == holder = Mac /\ holder' = None /\ UNCHANGED <<paired, made, talk>>

\* code: host/src/remote/access.ts:32
\* words: A phone is removed. Its lease and its conversation are gone at once.
Revoke(p) ==
  /\ p \in paired /\ paired' = paired \ {p} /\ UNCHANGED made
  /\ holder' = IF holder = p THEN None ELSE holder
  /\ IF owner = p THEN Forget ELSE UNCHANGED talk

\* code: host/src/remote/relay.ts:985
\* words: The Mac slept, changed its home or shut its remote access. Nothing is kept for later.
Drop ==
  /\ holder # Mac /\ (holder # None \/ owner # None)
  /\ holder' = None /\ UNCHANGED <<paired, made>> /\ Forget

Next ==
  \/ \E p \in Phones : Connect(p)
  \/ Begin \/ Call \/ Return \/ HangUp \/ NoAnswer \/ Lose
  \/ Ask \/ StartTool \/ EndTool \/ Answer
  \/ Tick \/ StopWork \/ GiveUp
  \/ TakeOver \/ MacDone \/ Drop
  \/ \E p \in Phones : Revoke(p)
\* words: Time passes, and the Mac's timers fire.
Fair == WF_vars(Tick) /\ WF_vars(StopWork) /\ WF_vars(GiveUp)
Spec == Init /\ [][Next]_vars /\ Fair

\* words: A conversation is only ever on the live lease of its own phone.
OnItsLease == Attached => on = made /\ holder \in Phones /\ holder = owner /\ away = 0

\* words: Only a call is kept for a phone that is away.
OnlyCallsAreKept == Waiting => called

\* words: Without a conversation there is no voice service and no work.
NothingLeft == owner = None => ~Attached /\ ~called /\ ~voice /\ work = "none"

\* words: Only paired phones hold the lease or have a conversation here.
OnlyPaired == owner \in paired \cup {None} /\ holder \in paired \cup {None, Mac}

\* words: While the user talks on the Mac there is no conversation of a phone.
MacIsAlone == holder = Mac => owner = None

\* words: Without a lease hobkin works for no longer than the lease would have lasted.
WorkIsShort == Waiting /\ work # "none" => away <= Grace

\* words: A lease has a number of its own, counted from 1.
Numbered == holder # None => made # 0

Inv == TypeOK /\ OnItsLease /\ OnlyCallsAreKept /\ NothingLeft /\ OnlyPaired /\ MacIsAlone /\ WorkIsShort /\ Numbered

ToolStep == work # "tool" /\ work' = "tool" => holder \in paired /\ holder = owner /\ on = made
\* words: A tool starts only on the live lease of the paired phone whose conversation it is.
ToolsNeedTheLease == [][ToolStep]_vars

OverStep == /\ talks' >= talks
            /\ (talks' = talks /\ owner = None) => owner' = None
            /\ (talks' = talks /\ owner' # None) => owner' = owner
\* words: A conversation that is over never comes back, and none passes to another phone.
StaysOver == [][OverStep]_vars

QuietStep == called /\ (~called' \/ talks' # talks) => (voice' => talks' # talks) /\ (owner' # owner => work' = "none")
\* words: When a call ends, for whatever reason, the voice service closes in the same step. When the conversation is over too, so is hobkin's work.
EndsAtOnce == [][QuietStep]_vars

\* Checked by TLC, not proved.
\* words: A lost call is taken up again or forgotten. It never waits for good.
NotForever == Waiting ~> ~Waiting

\* The model counts leases and conversations without end. TLC looks at runs of this many.
Bound == made <= 3 /\ talks <= 3

LEMMA Initially == Init => Inv
  BY ConstantsOK, SMT DEF Init, Inv, TypeOK, OnItsLease, OnlyCallsAreKept, NothingLeft, OnlyPaired, MacIsAlone,
     WorkIsShort, Numbered, Waiting, Attached

Steps == Inv' /\ ToolStep /\ OverStep /\ QuietStep
LEMMA Inductive == Inv /\ [Next]_vars => Steps
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Steps
  OBVIOUS
<1> USE ConstantsOK DEF Steps, Inv, TypeOK, OnItsLease, OnlyCallsAreKept, NothingLeft, OnlyPaired, MacIsAlone,
     WorkIsShort, Numbered, Waiting, Attached, ToolStep, OverStep, QuietStep, lease, talk, vars, Forget
<1>1. ASSUME NEW p \in Phones, Connect(p) PROVE Steps
  BY <1>1, SMTT(30) DEF Connect
<1>2. CASE Begin
  BY <1>2, SMTT(30) DEF Begin
<1>3. CASE Call
  BY <1>3, SMTT(30) DEF Call
<1>4. CASE Return
  BY <1>4, SMTT(30) DEF Return
<1>5. CASE HangUp
  BY <1>5, SMTT(30) DEF HangUp
<1>6. CASE Lose
  BY <1>6, SMTT(30) DEF Lose
<1>7. CASE Ask
  BY <1>7, SMTT(30) DEF Ask
<1>8. CASE StartTool
  BY <1>8, SMTT(30) DEF StartTool
<1>9. CASE EndTool
  BY <1>9, SMTT(30) DEF EndTool
<1>10. CASE Answer
  BY <1>10, SMTT(30) DEF Answer
<1>11. CASE Tick
  BY <1>11, SMTT(30) DEF Tick
<1>12. CASE StopWork
  BY <1>12, SMTT(30) DEF StopWork
<1>13. CASE GiveUp
  BY <1>13, SMTT(30) DEF GiveUp
<1>14. CASE TakeOver
  BY <1>14, SMTT(30) DEF TakeOver
<1>15. CASE MacDone
  BY <1>15, SMTT(30) DEF MacDone
<1>16. CASE Drop
  BY <1>16, SMTT(30) DEF Drop
<1>17. ASSUME NEW p \in Phones, Revoke(p) PROVE Steps
  BY <1>17, SMTT(30) DEF Revoke
<1>18. CASE NoAnswer
  BY <1>18, SMTT(30) DEF NoAnswer
<1>19. CASE UNCHANGED vars
  BY <1>19, SMTT(30)
<1>20. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17,
     <1>18, <1>19 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY Initially, Inductive, PTL DEF Spec, Steps

THEOREM CallLine ==
  Spec => [](OnItsLease /\ OnlyCallsAreKept /\ NothingLeft /\ OnlyPaired /\ MacIsAlone /\ WorkIsShort)
          /\ ToolsNeedTheLease /\ StaysOver /\ EndsAtOnce
<1>1. Inv => OnItsLease /\ OnlyCallsAreKept /\ NothingLeft /\ OnlyPaired /\ MacIsAlone /\ WorkIsShort
  BY DEF Inv
<1>2. QED
  BY <1>1, AlwaysInv, Inductive, PTL DEF Spec, Steps, ToolsNeedTheLease, StaysOver, EndsAtOnce
====
