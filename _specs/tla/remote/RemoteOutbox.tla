---- MODULE RemoteOutbox ----
\* models: _specs/102-remote-messaging/spec.md, ../hobkin-ios/_specs/002-messaging/spec.md (pre-implementation design)
\* words: A message sent from the phone takes effect on the Mac at most once for each time the user sent it, whatever gets lost on the way.
EXTENDS Naturals, TLAPS
CONSTANTS Messages, MaxTaps, MaxRun

\* <<m, k>> stands for the message_id of the k-th tap on message m, and run for
\* host_boot. A session is always with the run that is there now. An agent_start with its
\* request_id is such a message too.
\* The phone keeps taps, state and handed in a file. handed is the run a message last
\* went out to, and 0 means it never did.
\* known is every id the Mac took in this run (see Take). chat is what the Mac's
\* conversation shows, by `sent`, and it outlives the run.
VARIABLES taps, state, handed, up, requests, answers, run, known, chat, effects
phone == <<taps, state, handed>>
wire == <<up, requests, answers>>
mac == <<run, known, chat, effects>>
vars == <<phone, wire, mac>>

Ids == Messages \X Nat
\* words: The id of the last tap on a message.
Id(m) == <<m, taps[m]>>
States == {"none", "waiting", "sending", "delivered", "failed"}

TypeOK ==
  /\ taps \in [Messages -> Nat] /\ state \in [Messages -> States]
  /\ handed \in [Messages -> Nat] /\ effects \in [Messages -> Nat]
  /\ up \in BOOLEAN /\ run \in Nat
  /\ requests \subseteq Ids /\ answers \subseteq Ids
  /\ known \subseteq Ids /\ chat \subseteq Ids

Init ==
  /\ taps = [m \in Messages |-> 0] /\ state = [m \in Messages |-> "none"]
  /\ handed = [m \in Messages |-> 0] /\ effects = [m \in Messages |-> 0]
  /\ up = FALSE /\ run = 1
  /\ requests = {} /\ answers = {} /\ known = {} /\ chat = {}

\* code: ../hobkin-ios/_specs/002-messaging/spec.md:21
\* words: The user sends a message, or sends a failed one again. Each tap makes a new id with a permission of its own to act once.
Tap(m) ==
  /\ state[m] \in {"none", "failed"}
  /\ taps' = [taps EXCEPT ![m] = taps[m] + 1]
  /\ state' = [state EXCEPT ![m] = "waiting"]
  /\ UNCHANGED <<handed, wire, mac>>

\* code: ../hobkin-ios/_specs/002-messaging/spec.md:21
\* words: A message that never went out stops waiting after a minute.
Expire(m) ==
  /\ state[m] = "waiting"
  /\ state' = [state EXCEPT ![m] = "failed"]
  /\ UNCHANGED <<taps, handed, wire, mac>>

\* code: _specs/102-remote-messaging/spec.md:19
\* words: A session starts, and the phone learns which run of the Mac's host it is with.
Connect ==
  /\ ~up /\ up' = TRUE
  /\ UNCHANGED <<requests, answers, phone, mac>>

LoseSession == up' = FALSE /\ requests' = {} /\ answers' = {}

\* code: _specs/102-remote-messaging/spec.md:20
\* words: The connection drops or the app is closed. Requests and answers on their way are lost, and the Mac's host goes on.
Drop ==
  /\ up /\ LoseSession
  /\ UNCHANGED <<phone, mac>>

\* code: _specs/102-remote-messaging/spec.md:57
\* words: The Mac's host starts again. It has forgotten every id, and the session is over.
Restart ==
  /\ run' = run + 1 /\ known' = {} /\ LoseSession
  /\ UNCHANGED <<phone, chat, effects>>

\* code: ../hobkin-ios/_specs/002-messaging/spec.md:21
\* words: A waiting message goes out. The phone saves that it did, and to which run, before the request leaves.
HandOver(m) ==
  /\ up /\ state[m] = "waiting"
  /\ state' = [state EXCEPT ![m] = "sending"]
  /\ handed' = [handed EXCEPT ![m] = run]
  /\ requests' = requests \cup {Id(m)}
  /\ UNCHANGED <<taps, up, answers, mac>>

\* code: ../hobkin-ios/_specs/002-messaging/spec.md:21
\* words: The phone sends the same id again by itself, as often as it likes, but only to the run it went to before.
HandAgain(m) ==
  /\ up /\ state[m] = "sending" /\ handed[m] = run
  /\ requests' = requests \cup {Id(m)}
  /\ UNCHANGED <<phone, up, answers, mac>>

\* code: _specs/102-remote-messaging/spec.md:57
\* words: The Mac takes an id it does not know. It remembers the id before anything is awaited, acts once, and answers when it has acted. It must not forget an id the phone may still repeat.
Take ==
  \E id \in requests :
    /\ id \notin known
    /\ requests' = requests \ {id}
    /\ known' = known \cup {id}
    /\ effects' = [effects EXCEPT ![id[1]] = effects[id[1]] + 1]
    /\ chat' = chat \cup {id}
    /\ answers' = answers \cup {id}
    /\ UNCHANGED <<phone, up, run>>

\* code: _specs/102-remote-messaging/spec.md:57
\* words: The Mac knows the id: it gives the same answer and does nothing else.
AnswerAgain ==
  \E id \in requests :
    /\ id \in known
    /\ requests' = requests \ {id}
    /\ answers' = answers \cup {id}
    /\ UNCHANGED <<phone, up, mac>>

\* code: _specs/102-remote-messaging/spec.md:58
\* words: An answer reaches the phone. If the message still waits for it, the message is delivered.
HearAnswer ==
  \E id \in answers :
    /\ answers' = answers \ {id}
    /\ state' = IF id = Id(id[1]) /\ state[id[1]] = "sending"
                THEN [state EXCEPT ![id[1]] = "delivered"] ELSE state
    /\ UNCHANGED <<taps, handed, up, requests, mac>>

\* code: _specs/102-remote-messaging/spec.md:46
\* words: The phone finds the message in the conversation, by its id and never by its words. It was delivered, also when the phone had already called it failed.
Found(m) ==
  /\ up /\ state[m] \in {"sending", "failed"} /\ Id(m) \in chat
  /\ state' = [state EXCEPT ![m] = "delivered"]
  /\ UNCHANGED <<taps, handed, wire, mac>>

\* code: ../hobkin-ios/_specs/002-messaging/spec.md:21
\* words: After a restart of the Mac, once the conversation is up to date, the phone does not find the message and calls it failed. It may have had its effect all the same, since a main chat can be reset and holds only its last 100 messages.
NotFound(m) ==
  /\ up /\ state[m] = "sending" /\ handed[m] # run
  /\ state' = [state EXCEPT ![m] = "failed"]
  /\ UNCHANGED <<taps, handed, wire, mac>>

Next ==
  \/ \E m \in Messages : Tap(m)
  \/ \E m \in Messages : Expire(m)
  \/ Connect \/ Drop \/ Restart
  \/ \E m \in Messages : HandOver(m)
  \/ \E m \in Messages : HandAgain(m)
  \/ Take \/ AnswerAgain \/ HearAnswer
  \/ \E m \in Messages : Found(m)
  \/ \E m \in Messages : NotFound(m)

Moves(m) == HandOver(m) \/ HandAgain(m) \/ Found(m) \/ NotFound(m)
\* words: What must happen in the end if it stays possible: connecting, the phone's next move for each message, and the Mac's answer.
Fair ==
  /\ WF_vars(Connect) /\ WF_vars(Take) /\ WF_vars(AnswerAgain) /\ WF_vars(HearAnswer)
  /\ \A m \in Messages : WF_vars(Moves(m))
Spec == Init /\ [][Next]_vars /\ Fair

\* words: How far TLC looks. The proof has no such limits.
SmallWorld == run <= MaxRun /\ \A m \in Messages : taps[m] <= MaxTaps

\* words: A message never takes effect more often than the user sent it.
NoMoreThanSent == \A m \in Messages : effects[m] <= taps[m]

\* words: Delivered means it took effect at least once.
DeliveredHappened == \A m \in Messages : state[m] = "delivered" => effects[m] >= 1

\* words: A message never handed to the Mac has had no effect.
NeverHandedNothing == \A m \in Messages : handed[m] = 0 => effects[m] = 0

\* words: The last tap has not been used while its message waits, or went to this run and the Mac has not taken it.
TapUnused ==
  \A m \in Messages :
    state[m] = "waiting" \/ (handed[m] = run /\ Id(m) \notin known)
      => effects[m] < taps[m] /\ Id(m) \notin chat

\* words: A message that waits or failed did not go to the run that is there now.
OneRunEach ==
  /\ run >= 1
  /\ \A m \in Messages :
       /\ handed[m] <= run
       /\ state[m] \in {"none", "waiting", "failed"} => handed[m] # run

\* words: A request on its way is for a message's last tap, and goes to the run the phone saved.
OnlyLastTap == \A id \in requests : id = Id(id[1]) /\ handed[id[1]] = run

\* words: Whatever the Mac answers, remembers or shows was tapped, was handed over and took effect.
MacKeepsTrack ==
  /\ answers \subseteq known /\ known \subseteq chat
  /\ \A id \in chat : id[2] <= taps[id[1]] /\ effects[id[1]] >= 1 /\ handed[id[1]] # 0

Inv ==
  /\ TypeOK /\ NoMoreThanSent /\ DeliveredHappened /\ NeverHandedNothing
  /\ TapUnused /\ OneRunEach /\ OnlyLastTap /\ MacKeepsTrack

EffectStep ==
  \A m \in Messages : effects'[m] # effects[m] =>
    /\ effects'[m] = effects[m] + 1
    /\ Id(m) \notin chat /\ chat' = chat \cup {Id(m)}
\* words: Every effect is the first one of its tap, so no single tap acts twice.
OncePerTap == [][EffectStep]_vars

\* Checked by TLC, not proved.
Quiet == ~(Drop \/ Restart)
\* words: Once the connection and the Mac's host stay up, every message sent ends as delivered or failed.
Settles ==
  <>[][Quiet]_vars => \A m \in Messages :
    state[m] \in {"waiting", "sending"} ~> state[m] \in {"delivered", "failed"}

LEMMA Initially == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Ids, Id, States, NoMoreThanSent, DeliveredHappened,
     NeverHandedNothing, TapUnused, OneRunEach, OnlyLastTap, MacKeepsTrack

LEMMA Inductive == Inv /\ [Next]_vars => Inv' /\ EffectStep
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv' /\ EffectStep
  OBVIOUS
<1> USE DEF Inv, TypeOK, Ids, Id, States, NoMoreThanSent, DeliveredHappened, NeverHandedNothing,
     TapUnused, OneRunEach, OnlyLastTap, MacKeepsTrack, EffectStep, phone, wire, mac
<1>1. ASSUME NEW m \in Messages, Tap(m) PROVE Inv' /\ EffectStep
  BY <1>1, SMTT(30) DEF Tap
<1>2. ASSUME NEW m \in Messages, Expire(m) PROVE Inv' /\ EffectStep
  BY <1>2, SMTT(30) DEF Expire
<1>3. CASE Connect
  BY <1>3, SMTT(30) DEF Connect
<1>4. CASE Drop
  BY <1>4, SMTT(30) DEF Drop, LoseSession
<1>5. CASE Restart
  BY <1>5, SMTT(30) DEF Restart, LoseSession
<1>6. ASSUME NEW m \in Messages, HandOver(m) PROVE Inv' /\ EffectStep
  BY <1>6, SMTT(30) DEF HandOver
<1>7. ASSUME NEW m \in Messages, HandAgain(m) PROVE Inv' /\ EffectStep
  BY <1>7, SMTT(30) DEF HandAgain
<1>8. CASE Take
  BY <1>8, SMTT(30) DEF Take
<1>9. CASE AnswerAgain
  BY <1>9, SMTT(30) DEF AnswerAgain
<1>10. CASE HearAnswer
  BY <1>10, SMTT(30) DEF HearAnswer
<1>11. ASSUME NEW m \in Messages, Found(m) PROVE Inv' /\ EffectStep
  BY <1>11, SMTT(30) DEF Found
<1>12. ASSUME NEW m \in Messages, NotFound(m) PROVE Inv' /\ EffectStep
  BY <1>12, SMTT(30) DEF NotFound
<1>13. CASE UNCHANGED vars
  BY <1>13, SMTT(30) DEF vars
<1>14. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY Initially, Inductive, PTL DEF Spec

THEOREM SentOnce == Spec => [](NoMoreThanSent /\ DeliveredHappened /\ NeverHandedNothing) /\ OncePerTap
<1>1. Inv => NoMoreThanSent /\ DeliveredHappened /\ NeverHandedNothing
  BY DEF Inv
<1>2. QED
  BY <1>1, AlwaysInv, Inductive, PTL DEF Spec, OncePerTap
====
