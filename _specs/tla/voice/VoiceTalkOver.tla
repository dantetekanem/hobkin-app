---- MODULE VoiceTalkOver ----
\* models: ui/src/features/voice/talk-over.ts, ui/src/features/voice/audio.ts
\* words: The user can talk over hobkin through the same Mac's speakers. hobkin turns itself down to hear who is talking, always comes back to full volume, and sends on what the user said while it talked.
EXTENDS Naturals, TLAPS
CONSTANT MaxWords
ASSUME ConstantsOK == MaxWords \in Nat /\ MaxWords >= 1

\* A word is any stretch of the user's sound. said = waiting + sent + aged, always.
\* The room is an assumption, not a result: an echo goes down with the speakers, so once
\* hobkin is down and its earlier echo is over, only a person can still be loud. A model
\* cannot show how often a real room breaks that, or how soft a voice may be.
VARIABLES sound, probe, ducked, waiting, said, sent, aged, stopped
words == <<said, sent, aged>>
vars == <<sound, probe, ducked, waiting, words, stopped>>

TypeOK ==
  /\ sound \in {"silent", "talking", "tail"}
  /\ probe \in {"off", "asking", "settled"}
  /\ ducked \in BOOLEAN
  /\ waiting \in Nat /\ said \in Nat /\ sent \in Nat /\ aged \in Nat
  /\ said <= MaxWords
  /\ stopped \in {"no", "voice", "button"}

Init ==
  /\ sound = "silent" /\ probe = "off" /\ ducked = FALSE
  /\ waiting = 0 /\ said = 0 /\ sent = 0 /\ aged = 0 /\ stopped = "no"

FullVolume == probe' = "off" /\ ducked' = FALSE

\* code: ui/src/features/voice/audio.ts:905
\* words: hobkin starts to talk, or goes on while its last sound still rings.
Reply ==
  /\ sound # "talking" /\ sound' = "talking" /\ stopped' = "no"
  /\ UNCHANGED <<probe, ducked, waiting, words>>

\* code: ui/src/features/voice/audio.ts:781
\* words: While hobkin is silent the microphone goes straight through.
SayInSilence ==
  /\ sound = "silent" /\ said < MaxWords
  /\ said' = said + 1 /\ sent' = sent + 1
  /\ UNCHANGED <<sound, probe, ducked, waiting, aged, stopped>>

\* code: ui/src/features/voice/talk-over.ts:98
\* words: While hobkin talks, what the user says waits here.
SayOver ==
  /\ sound # "silent" /\ said < MaxWords
  /\ said' = said + 1 /\ waiting' = waiting + 1
  /\ UNCHANGED <<sound, probe, ducked, sent, aged, stopped>>

\* code: ui/src/features/voice/talk-over.ts:107
\* words: At the first loud sound, an echo or a voice, hobkin turns itself down.
Duck ==
  /\ sound = "talking" /\ probe = "off"
  /\ probe' = "asking" /\ ducked' = TRUE
  /\ UNCHANGED <<sound, waiting, words, stopped>>

\* code: ui/src/features/voice/talk-over.ts:89
\* words: The echo made before the volume went down is over.
Settle ==
  /\ probe = "asking" /\ probe' = "settled"
  /\ UNCHANGED <<sound, ducked, waiting, words, stopped>>

\* code: ui/src/features/voice/audio.ts:768
\* words: The user is talking. hobkin stops, and everything that waited goes out at once.
Open ==
  /\ sound # "silent" /\ waiting > 0
  /\ sound' = "silent" /\ FullVolume /\ stopped' = "voice"
  /\ sent' = sent + waiting /\ waiting' = 0
  /\ UNCHANGED <<said, aged>>

\* code: ui/src/features/voice/talk-over.ts:153
\* words: It was an echo, or too soft to tell. hobkin comes back up, and what waited still waits.
Restore ==
  /\ probe = "settled" /\ FullVolume
  /\ UNCHANGED <<sound, waiting, words, stopped>>

\* code: ui/src/features/voice/talk-over.ts:99
\* words: Sound that never stood out from the echo leaves the one-second window.
Age ==
  /\ sound = "talking" /\ probe = "off" /\ waiting > 0
  /\ aged' = aged + waiting /\ waiting' = 0
  /\ UNCHANGED <<sound, probe, ducked, said, sent, stopped>>

\* code: ui/src/features/voice/audio.ts:758
\* words: hobkin finished by itself, and the room still rings.
Finish ==
  /\ sound = "talking" /\ sound' = "tail"
  /\ UNCHANGED <<probe, ducked, waiting, words, stopped>>

\* code: ui/src/features/voice/talk-over.ts:114
\* words: A sentence that had begun goes out. Leftover echo does not.
LetGo ==
  /\ waiting' = 0 /\ UNCHANGED said
  /\ \/ sent' = sent + waiting /\ UNCHANGED aged
     \/ aged' = aged + waiting /\ UNCHANGED sent

\* code: ui/src/features/voice/audio.ts:776
\* words: The ringing is over: full volume again, and the microphone goes straight through.
Quieten ==
  /\ sound = "tail" /\ sound' = "silent" /\ FullVolume /\ LetGo
  /\ UNCHANGED stopped

\* code: ui/src/features/voice/audio.ts:977
\* words: Esc, the orb, Cancel or the host stops hobkin at any moment.
Button ==
  /\ sound # "silent" /\ sound' = "silent" /\ FullVolume /\ LetGo
  /\ stopped' = "button"

Next ==
  \/ Reply \/ SayInSilence \/ SayOver \/ Duck \/ Settle \/ Open
  \/ Restore \/ Age \/ Finish \/ Quieten \/ Button
Spec == Init /\ [][Next]_vars

\* words: hobkin is turned down only while it listens for who is talking, and never once it is silent.
VolumeComesBack ==
  /\ ducked <=> probe # "off"
  /\ sound = "silent" => ~ducked

\* words: Everything the user said is waiting, was sent, or never stood out from the echo. When hobkin is silent nothing waits.
NothingVanishes ==
  /\ said = waiting + sent + aged
  /\ sound = "silent" => waiting = 0

\* words: When a voice stopped hobkin, there was a voice, and its words went out.
OnlyAVoiceStops == stopped = "voice" => sent > 0 /\ sound = "silent"

Inv == TypeOK /\ VolumeComesBack /\ NothingVanishes /\ OnlyAVoiceStops

LEMMA Initially == Init => Inv
  BY ConstantsOK, SMT DEF Init, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops

LEMMA Inductive == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Reply
  BY <1>1, ConstantsOK, SMTT(30) DEF Reply, words, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>2. CASE SayInSilence
  BY <1>2, ConstantsOK, SMTT(30) DEF SayInSilence, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>3. CASE SayOver
  BY <1>3, ConstantsOK, SMTT(30) DEF SayOver, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>4. CASE Duck
  BY <1>4, ConstantsOK, SMTT(30) DEF Duck, words, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>5. CASE Settle
  BY <1>5, ConstantsOK, SMTT(30) DEF Settle, words, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>6. CASE Open
  BY <1>6, ConstantsOK, SMTT(30) DEF Open, FullVolume, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>7. CASE Restore
  BY <1>7, ConstantsOK, SMTT(30) DEF Restore, FullVolume, words, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>8. CASE Age
  BY <1>8, ConstantsOK, SMTT(30) DEF Age, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>9. CASE Finish
  BY <1>9, ConstantsOK, SMTT(30) DEF Finish, words, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>10. CASE Quieten
  BY <1>10, ConstantsOK, SMTT(30) DEF Quieten, LetGo, FullVolume, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>11. CASE Button
  BY <1>11, ConstantsOK, SMTT(30) DEF Button, LetGo, FullVolume, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>12. CASE UNCHANGED vars
  BY <1>12, ConstantsOK, SMTT(30) DEF vars, words, Inv, TypeOK, VolumeComesBack, NothingVanishes, OnlyAVoiceStops
<1>13. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12 DEF Next

THEOREM AlwaysHeard == Spec => []Inv
  BY Initially, Inductive, PTL DEF Spec
====
