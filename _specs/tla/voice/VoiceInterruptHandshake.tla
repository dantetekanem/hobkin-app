---- MODULE VoiceInterruptHandshake ----
\* models: ui/src/features/voice/store.ts, host/src/voice/bridge.ts
\* words: Sequenced client interrupt acknowledgments over the FIFO local WebSocket prevent in-flight pre-interrupt PCM audio from re-engaging client playback and muting the microphone, while allowing post-interrupt audio from new turns to play cleanly even if an unsolicited provider interrupt races on the wire.
EXTENDS Naturals, Sequences, SequenceTheorems, TLAPS
CONSTANTS MaxSeq, MaxQueue
ASSUME ConstantsOK ==
  /\ MaxSeq \in Nat /\ MaxSeq >= 1
  /\ MaxQueue \in Nat /\ MaxQueue >= 2

VARIABLES
  clientSeq,
  awaitingSeq,
  clientPlaying,
  clientPlayedTurn,
  hostSeenSeq,
  hostTurn,
  hostSuppressed,
  c2h,
  h2c,
  everDroppedInFlight,
  everProviderRace
vars == <<clientSeq, awaitingSeq, clientPlaying, clientPlayedTurn, hostSeenSeq, hostTurn, hostSuppressed, c2h, h2c, everDroppedInFlight, everProviderRace>>

\* Message records in FIFO channels:
\* c2h elements: integer interrupt sequence numbers in 1..MaxSeq
\* h2c elements:
\*   [kind |-> "audio", turn |-> t]       where t \in 0..MaxSeq (turn epoch when host emitted audio)
\*   [kind |-> "ack", seq |-> s]          where s \in 1..MaxSeq (host ack to client interrupt s)
\*   [kind |-> "provider_int"]            (unsolicited provider interrupt, no seq)

H2CMsg ==
  {[kind |-> "audio", turn |-> t] : t \in 0..MaxSeq}
  \cup {[kind |-> "ack", seq |-> s] : s \in 1..MaxSeq}
  \cup {[kind |-> "provider_int"]}

TypeOK ==
  /\ clientSeq \in 0..MaxSeq
  /\ awaitingSeq \in 0..MaxSeq
  /\ clientPlaying \in BOOLEAN
  /\ clientPlayedTurn \in 0..MaxSeq
  /\ hostSeenSeq \in 0..MaxSeq
  /\ hostTurn \in 0..MaxSeq
  /\ hostSuppressed \in BOOLEAN
  /\ c2h \in Seq(1..MaxSeq)
  /\ h2c \in Seq(H2CMsg)
  /\ everDroppedInFlight \in BOOLEAN
  /\ everProviderRace \in BOOLEAN

Init ==
  /\ clientSeq = 0
  /\ awaitingSeq = 0
  /\ clientPlaying = FALSE
  /\ clientPlayedTurn = 0
  /\ hostSeenSeq = 0
  /\ hostTurn = 0
  /\ hostSuppressed = FALSE
  /\ c2h = <<>>
  /\ h2c = <<>>
  /\ everDroppedInFlight = FALSE
  /\ everProviderRace = FALSE

\* code: host/src/voice/bridge.ts:1349
\* words: While unsuppressed, host forwards audio belonging to the current turn epoch (>= hostSeenSeq).
HostSendAudio ==
  /\ ~hostSuppressed
  /\ Len(h2c) < MaxQueue
  /\ h2c' = Append(h2c, [kind |-> "audio", turn |-> hostTurn])
  /\ UNCHANGED <<clientSeq, awaitingSeq, clientPlaying, clientPlayedTurn, hostSeenSeq, hostTurn, hostSuppressed, c2h, everDroppedInFlight, everProviderRace>>

\* code: host/src/voice/bridge.ts:1408
\* words: Provider sends an unsolicited interrupt (no seq) that can race with a client interrupt on the wire.
HostProviderInterrupt ==
  /\ Len(h2c) < MaxQueue
  /\ hostSuppressed' = FALSE
  /\ h2c' = Append(h2c, [kind |-> "provider_int"])
  /\ everProviderRace' = TRUE
  /\ UNCHANGED <<clientSeq, awaitingSeq, clientPlaying, clientPlayedTurn, hostSeenSeq, hostTurn, c2h, everDroppedInFlight>>

\* code: ui/src/features/voice/store.ts:808
\* words: Client barge-in or manual interrupt flushes playback immediately, stamps a new monotonic sequence, and gates incoming audio until the host acks that exact sequence.
ClientInterrupt ==
  /\ clientSeq < MaxSeq
  /\ Len(c2h) < MaxQueue
  /\ clientSeq' = clientSeq + 1
  /\ awaitingSeq' = clientSeq + 1
  /\ clientPlaying' = FALSE
  /\ c2h' = Append(c2h, clientSeq + 1)
  /\ UNCHANGED <<clientPlayedTurn, hostSeenSeq, hostTurn, hostSuppressed, h2c, everDroppedInFlight, everProviderRace>>

\* code: host/src/voice/bridge.ts:973
\* words: Host processes a client interrupt in FIFO order, suppresses the interrupted turn, advances hostSeenSeq and hostTurn epoch, and echoes the exact sequence ack.
HostProcessInterrupt ==
  /\ Len(c2h) > 0
  /\ Len(h2c) < MaxQueue
  /\ LET s == Head(c2h) IN
     /\ c2h' = Tail(c2h)
     /\ hostSeenSeq' = s
     /\ hostTurn' = s
     /\ hostSuppressed' = TRUE
     /\ h2c' = Append(h2c, [kind |-> "ack", seq |-> s])
  /\ UNCHANGED <<clientSeq, awaitingSeq, clientPlaying, clientPlayedTurn, everDroppedInFlight, everProviderRace>>

\* code: host/src/voice/bridge.ts:1414
\* words: Once the interrupted provider turn ends, host clears suppression so audio from the new turn epoch (>= hostSeenSeq) can flow.
HostEndSuppressedTurn ==
  /\ hostSuppressed
  /\ hostSuppressed' = FALSE
  /\ UNCHANGED <<clientSeq, awaitingSeq, clientPlaying, clientPlayedTurn, hostSeenSeq, hostTurn, c2h, h2c, everDroppedInFlight, everProviderRace>>

\* code: ui/src/features/voice/store.ts:616
\* words: Client drops any binary audio chunk arriving while awaiting its latest interrupt ack so stale pre-interrupt frames never re-engage playback/echo gating.
ClientDropGatedAudio ==
  /\ Len(h2c) > 0
  /\ Head(h2c).kind = "audio"
  /\ awaitingSeq > 0
  /\ h2c' = Tail(h2c)
  /\ everDroppedInFlight' = TRUE
  /\ UNCHANGED <<clientSeq, awaitingSeq, clientPlaying, clientPlayedTurn, hostSeenSeq, hostTurn, hostSuppressed, c2h, everProviderRace>>

\* code: ui/src/features/voice/store.ts:617
\* words: Client plays binary audio only when not awaiting an interrupt ack; FIFO ordering guarantees its turn epoch is >= clientSeq.
ClientPlayAudio ==
  /\ Len(h2c) > 0
  /\ Head(h2c).kind = "audio"
  /\ awaitingSeq = 0
  /\ h2c' = Tail(h2c)
  /\ clientPlaying' = TRUE
  /\ clientPlayedTurn' = Head(h2c).turn
  /\ UNCHANGED <<clientSeq, awaitingSeq, hostSeenSeq, hostTurn, hostSuppressed, c2h, everDroppedInFlight, everProviderRace>>

\* code: ui/src/features/voice/store.ts:731
\* words: Client receives a sequenced interrupt ack; clears the audio gate only when ack.seq >= awaitingSeq.
ClientRecvAck ==
  /\ Len(h2c) > 0
  /\ Head(h2c).kind = "ack"
  /\ h2c' = Tail(h2c)
  /\ clientPlaying' = FALSE
  /\ awaitingSeq' = IF awaitingSeq > 0 /\ Head(h2c).seq >= awaitingSeq THEN 0 ELSE awaitingSeq
  /\ UNCHANGED <<clientSeq, clientPlayedTurn, hostSeenSeq, hostTurn, hostSuppressed, c2h, everDroppedInFlight, everProviderRace>>

\* code: ui/src/features/voice/store.ts:738
\* words: Client receives an unsolicited provider interrupt (no seq): flushes playback without prematurely clearing awaitingSeq.
ClientRecvProviderInterrupt ==
  /\ Len(h2c) > 0
  /\ Head(h2c).kind = "provider_int"
  /\ h2c' = Tail(h2c)
  /\ clientPlaying' = FALSE
  /\ UNCHANGED <<clientSeq, awaitingSeq, clientPlayedTurn, hostSeenSeq, hostTurn, hostSuppressed, c2h, everDroppedInFlight, everProviderRace>>

Next ==
  \/ HostSendAudio
  \/ HostProviderInterrupt
  \/ ClientInterrupt
  \/ HostProcessInterrupt
  \/ HostEndSuppressedTurn
  \/ ClientDropGatedAudio
  \/ ClientPlayAudio
  \/ ClientRecvAck
  \/ ClientRecvProviderInterrupt

Spec == Init /\ [][Next]_vars

\* words: Queue bounds kept for finite TLC exploration; safety holds for any queue depth.
SmallState == Len(c2h) <= MaxQueue /\ Len(h2c) <= MaxQueue

\* words: Sequences advance monotonically in FIFO order across client, c2h, host, and h2c.
SeqOrderOK ==
  /\ awaitingSeq \in {0, clientSeq}
  /\ hostSeenSeq <= clientSeq
  /\ hostTurn = hostSeenSeq
  /\ \A i \in 1..Len(c2h) :
       /\ hostSeenSeq < c2h[i]
       /\ c2h[i] <= clientSeq
       /\ \A j \in 1..Len(c2h) : i < j => c2h[i] < c2h[j]
  /\ \A i \in 1..Len(h2c) :
       /\ (h2c[i].kind = "ack" => h2c[i].seq <= hostSeenSeq)
       /\ (h2c[i].kind = "audio" => h2c[i].turn <= hostTurn)
  /\ \A i, j \in 1..Len(h2c) :
       (i < j /\ h2c[i].kind = "ack" /\ h2c[j].kind = "audio") => h2c[i].seq <= h2c[j].turn

\* words: Whenever the client is not awaiting an interrupt ack, every queued audio frame in h2c belongs to turn epoch >= clientSeq and host has already processed clientSeq.
GateClearsOnlyAfterStaleDrained ==
  (awaitingSeq = 0) =>
    /\ hostSeenSeq = clientSeq
    /\ c2h = <<>>
    /\ \A i \in 1..Len(h2c) : h2c[i].kind = "audio" => h2c[i].turn >= clientSeq

\* words: Client never plays stale audio from a turn prior to its latest interrupt, and never enters playback while awaiting an interrupt ack.
NoStalePlayback ==
  /\ awaitingSeq > 0 => ~clientPlaying
  /\ clientPlaying => clientPlayedTurn >= clientSeq

Inv ==
  /\ TypeOK
  /\ SeqOrderOK
  /\ GateClearsOnlyAfterStaleDrained
  /\ NoStalePlayback

\* No audio chunk from before the client's latest interrupt can ever be played.
StaleAudioNeverPlayed ==
  [][ClientPlayAudio => Head(h2c).turn >= clientSeq]_vars

LEMMA LenH2C ==
  ASSUME NEW s \in Seq(H2CMsg)
  PROVE Len(s) \in Nat
  BY LenProperties, SMT

LEMMA LenC2H ==
  ASSUME ConstantsOK, NEW s \in Seq(1..MaxSeq)
  PROVE /\ Len(s) \in Nat
        /\ (Len(s) = 0 <=> s = <<>>)
  BY LenProperties, EmptySeq, SMT

LEMMA AppendH2C ==
  ASSUME NEW s \in Seq(H2CMsg), NEW e \in H2CMsg
  PROVE /\ Append(s, e) \in Seq(H2CMsg)
        /\ Len(Append(s, e)) = Len(s) + 1
        /\ \A i \in 1..Len(s) : Append(s, e)[i] = s[i]
        /\ Append(s, e)[Len(s) + 1] = e
  BY AppendProperties, LenProperties, SMT

LEMMA TailH2C ==
  ASSUME NEW s \in Seq(H2CMsg), Len(s) > 0
  PROVE /\ Tail(s) \in Seq(H2CMsg)
        /\ Head(s) = s[1]
        /\ Head(s) \in H2CMsg
        /\ Len(Tail(s)) = Len(s) - 1
        /\ \A i \in 1..Len(Tail(s)) : Tail(s)[i] = s[i + 1]
  BY HeadTailProperties, LenProperties, SMT

LEMMA AppendC2H ==
  ASSUME ConstantsOK, NEW s \in Seq(1..MaxSeq), NEW e \in 1..MaxSeq
  PROVE /\ Append(s, e) \in Seq(1..MaxSeq)
        /\ Len(Append(s, e)) = Len(s) + 1
        /\ \A i \in 1..Len(s) : Append(s, e)[i] = s[i]
        /\ Append(s, e)[Len(s) + 1] = e
  BY AppendProperties, LenProperties, SMT

LEMMA TailC2H ==
  ASSUME ConstantsOK, NEW s \in Seq(1..MaxSeq), Len(s) > 0
  PROVE /\ Tail(s) \in Seq(1..MaxSeq)
        /\ Head(s) = s[1]
        /\ Head(s) \in 1..MaxSeq
        /\ Len(Tail(s)) = Len(s) - 1
        /\ \A i \in 1..Len(Tail(s)) : Tail(s)[i] = s[i + 1]
  BY HeadTailProperties, LenProperties, SMT

LEMMA H2CElemTypes ==
  ASSUME ConstantsOK, NEW s \in Seq(H2CMsg), NEW k \in 1..Len(s)
  PROVE /\ (s[k].kind = "ack" => s[k].seq \in 1..MaxSeq)
        /\ (s[k].kind = "audio" => s[k].turn \in 0..MaxSeq)
  BY ElementOfSeq, SMT DEF H2CMsg

LEMMA InitHolds == Init => Inv
  BY ConstantsOK, EmptySeq, SMT DEF Init, Inv, TypeOK, SeqOrderOK, GateClearsOnlyAfterStaleDrained, NoStalePlayback

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE HostSendAudio
  <2>0. [kind |-> "audio", turn |-> hostTurn] \in H2CMsg
    BY <1>1, ConstantsOK, SMT DEF Inv, TypeOK, H2CMsg
  <2>1. /\ Len(h2c) \in Nat
        /\ h2c' \in Seq(H2CMsg)
        /\ Len(h2c') = Len(h2c) + 1
        /\ \A i \in 1..Len(h2c) : h2c'[i] = h2c[i]
        /\ h2c'[Len(h2c) + 1] = [kind |-> "audio", turn |-> hostTurn]
    BY <1>1, <2>0, LenH2C, AppendH2C DEF Inv, TypeOK, HostSendAudio
  <2>2. TypeOK'
    BY <1>1, <2>1, ConstantsOK, SMT DEF Inv, TypeOK, HostSendAudio
  <2>3. SeqOrderOK'
    <3>1. \A i \in 1..Len(h2c') :
            /\ (h2c'[i].kind = "ack" => h2c'[i].seq <= hostSeenSeq')
            /\ (h2c'[i].kind = "audio" => h2c'[i].turn <= hostTurn')
      <4> TAKE i \in 1..Len(h2c')
      <4>1. CASE i <= Len(h2c)
        BY <1>1, <2>1, <4>1, SMT DEF Inv, TypeOK, SeqOrderOK, HostSendAudio
      <4>2. CASE i = Len(h2c) + 1
        BY <1>1, <2>1, <4>2, SMT DEF Inv, TypeOK, SeqOrderOK, HostSendAudio
      <4>3. QED
        BY <2>1, <4>1, <4>2, SMT
    <3>2. \A i, j \in 1..Len(h2c') :
            (i < j /\ h2c'[i].kind = "ack" /\ h2c'[j].kind = "audio") => h2c'[i].seq <= h2c'[j].turn
      <4> TAKE i \in 1..Len(h2c'), j \in 1..Len(h2c')
      <4>1. CASE j <= Len(h2c)
        BY <1>1, <2>1, <4>1, SMT DEF Inv, TypeOK, SeqOrderOK, HostSendAudio
      <4>2. CASE j = Len(h2c) + 1
        BY <1>1, <2>1, <4>2, SMT DEF Inv, TypeOK, SeqOrderOK, HostSendAudio
      <4>3. QED
        BY <2>1, <4>1, <4>2, SMT
    <3>3. QED
      BY <1>1, <3>1, <3>2, SMT DEF Inv, SeqOrderOK, HostSendAudio
  <2>4. GateClearsOnlyAfterStaleDrained'
    <3> SUFFICES ASSUME awaitingSeq' = 0
                 PROVE /\ hostSeenSeq' = clientSeq'
                       /\ c2h' = <<>>
                       /\ \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
      BY DEF GateClearsOnlyAfterStaleDrained
    <3>1. \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
      <4> TAKE i \in 1..Len(h2c')
      <4>1. CASE i <= Len(h2c)
        BY <1>1, <2>1, <4>1, SMT DEF Inv, SeqOrderOK, GateClearsOnlyAfterStaleDrained, HostSendAudio
      <4>2. CASE i = Len(h2c) + 1
        BY <1>1, <2>1, <4>2, SMT DEF Inv, SeqOrderOK, GateClearsOnlyAfterStaleDrained, HostSendAudio
      <4>3. QED
        BY <2>1, <4>1, <4>2, SMT
    <3>2. QED
      BY <1>1, <3>1, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, HostSendAudio
  <2>5. NoStalePlayback'
    BY <1>1, SMT DEF Inv, NoStalePlayback, HostSendAudio
  <2>6. QED
    BY <2>2, <2>3, <2>4, <2>5 DEF Inv
<1>2. CASE HostProviderInterrupt
  <2>0. [kind |-> "provider_int"] \in H2CMsg
    BY DEF H2CMsg
  <2>1. /\ Len(h2c) \in Nat
        /\ h2c' \in Seq(H2CMsg)
        /\ Len(h2c') = Len(h2c) + 1
        /\ \A i \in 1..Len(h2c) : h2c'[i] = h2c[i]
        /\ h2c'[Len(h2c) + 1] = [kind |-> "provider_int"]
    BY <1>2, <2>0, LenH2C, AppendH2C DEF Inv, TypeOK, HostProviderInterrupt
  <2>2. TypeOK'
    BY <1>2, <2>1, ConstantsOK, SMT DEF Inv, TypeOK, HostProviderInterrupt
  <2>3. SeqOrderOK'
    <3>1. \A i \in 1..Len(h2c') :
            /\ (h2c'[i].kind = "ack" => h2c'[i].seq <= hostSeenSeq')
            /\ (h2c'[i].kind = "audio" => h2c'[i].turn <= hostTurn')
      <4> TAKE i \in 1..Len(h2c')
      <4>1. CASE i <= Len(h2c)
        BY <1>2, <2>1, <4>1, SMT DEF Inv, SeqOrderOK, HostProviderInterrupt
      <4>2. CASE i = Len(h2c) + 1
        BY <1>2, <2>1, <4>2, SMT DEF Inv, SeqOrderOK, HostProviderInterrupt
      <4>3. QED
        BY <2>1, <4>1, <4>2, SMT
    <3>2. \A i, j \in 1..Len(h2c') :
            (i < j /\ h2c'[i].kind = "ack" /\ h2c'[j].kind = "audio") => h2c'[i].seq <= h2c'[j].turn
      <4> TAKE i \in 1..Len(h2c'), j \in 1..Len(h2c')
      <4>1. CASE j <= Len(h2c)
        BY <1>2, <2>1, <4>1, SMT DEF Inv, SeqOrderOK, HostProviderInterrupt
      <4>2. CASE j = Len(h2c) + 1
        BY <1>2, <2>1, <4>2, SMT DEF Inv, SeqOrderOK, HostProviderInterrupt
      <4>3. QED
        BY <2>1, <4>1, <4>2, SMT
    <3>3. QED
      BY <1>2, <3>1, <3>2, SMT DEF Inv, SeqOrderOK, HostProviderInterrupt
  <2>4. GateClearsOnlyAfterStaleDrained'
    <3> SUFFICES ASSUME awaitingSeq' = 0
                 PROVE /\ hostSeenSeq' = clientSeq'
                       /\ c2h' = <<>>
                       /\ \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
      BY DEF GateClearsOnlyAfterStaleDrained
    <3>1. \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
      <4> TAKE i \in 1..Len(h2c')
      <4>1. CASE i <= Len(h2c)
        BY <1>2, <2>1, <4>1, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, HostProviderInterrupt
      <4>2. CASE i = Len(h2c) + 1
        BY <1>2, <2>1, <4>2, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, HostProviderInterrupt
      <4>3. QED
        BY <2>1, <4>1, <4>2, SMT
    <3>2. QED
      BY <1>2, <3>1, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, HostProviderInterrupt
  <2>5. NoStalePlayback'
    BY <1>2, SMT DEF Inv, NoStalePlayback, HostProviderInterrupt
  <2>6. QED
    BY <2>2, <2>3, <2>4, <2>5 DEF Inv
<1>3. CASE ClientInterrupt
  <2>0. clientSeq + 1 \in 1..MaxSeq
    BY <1>3, ConstantsOK, SMT DEF Inv, TypeOK, ClientInterrupt
  <2>1. /\ Len(c2h) \in Nat
        /\ c2h' \in Seq(1..MaxSeq)
        /\ Len(c2h') = Len(c2h) + 1
        /\ \A i \in 1..Len(c2h) : c2h'[i] = c2h[i]
        /\ c2h'[Len(c2h) + 1] = clientSeq + 1
    BY <1>3, <2>0, ConstantsOK, LenC2H, AppendC2H DEF Inv, TypeOK, ClientInterrupt
  <2>2. TypeOK'
    BY <1>3, <2>1, ConstantsOK, SMT DEF Inv, TypeOK, ClientInterrupt
  <2>3. SeqOrderOK'
    <3>1. \A i \in 1..Len(c2h') :
            /\ hostSeenSeq' < c2h'[i]
            /\ c2h'[i] <= clientSeq'
            /\ \A j \in 1..Len(c2h') : i < j => c2h'[i] < c2h'[j]
      <4> TAKE i \in 1..Len(c2h')
      <4>1. hostSeenSeq' < c2h'[i] /\ c2h'[i] <= clientSeq'
        BY <1>3, <2>1, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, ClientInterrupt
      <4>2. \A j \in 1..Len(c2h') : i < j => c2h'[i] < c2h'[j]
        <5> TAKE j \in 1..Len(c2h')
        <5>1. CASE j <= Len(c2h)
          BY <1>3, <2>1, <5>1, SMT DEF Inv, TypeOK, SeqOrderOK, ClientInterrupt
        <5>2. CASE j = Len(c2h) + 1
          BY <1>3, <2>1, <5>2, SMT DEF Inv, TypeOK, SeqOrderOK, ClientInterrupt
        <5>3. QED
          BY <2>1, <5>1, <5>2, SMT
      <4>3. QED
        BY <4>1, <4>2
    <3>2. QED
      BY <1>3, <3>1, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, ClientInterrupt
  <2>4. GateClearsOnlyAfterStaleDrained'
    BY <1>3, ConstantsOK, SMT DEF Inv, TypeOK, GateClearsOnlyAfterStaleDrained, ClientInterrupt
  <2>5. NoStalePlayback'
    BY <1>3, ConstantsOK, SMT DEF Inv, TypeOK, NoStalePlayback, ClientInterrupt
  <2>6. QED
    BY <2>2, <2>3, <2>4, <2>5 DEF Inv
<1>4. CASE HostProcessInterrupt
  <2>0. /\ Len(c2h) \in Nat
        /\ Tail(c2h) \in Seq(1..MaxSeq)
        /\ Head(c2h) = c2h[1]
        /\ Head(c2h) \in 1..MaxSeq
        /\ Len(Tail(c2h)) = Len(c2h) - 1
        /\ \A i \in 1..Len(Tail(c2h)) : Tail(c2h)[i] = c2h[i + 1]
    BY <1>4, ConstantsOK, LenC2H, TailC2H DEF Inv, TypeOK, HostProcessInterrupt
  <2>1. [kind |-> "ack", seq |-> Head(c2h)] \in H2CMsg
    BY <2>0 DEF H2CMsg
  <2>2. /\ Len(h2c) \in Nat
        /\ h2c' \in Seq(H2CMsg)
        /\ Len(h2c') = Len(h2c) + 1
        /\ \A i \in 1..Len(h2c) : h2c'[i] = h2c[i]
        /\ h2c'[Len(h2c) + 1] = [kind |-> "ack", seq |-> Head(c2h)]
    BY <1>4, <2>1, LenH2C, AppendH2C DEF Inv, TypeOK, HostProcessInterrupt
  <2>3. TypeOK'
    BY <1>4, <2>0, <2>2, ConstantsOK, SMT DEF Inv, TypeOK, HostProcessInterrupt
  <2>4. SeqOrderOK'
    <3>1. hostSeenSeq < hostSeenSeq' /\ hostSeenSeq' <= clientSeq' /\ hostTurn' = hostSeenSeq'
      BY <1>4, <2>0, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, HostProcessInterrupt
    <3>2. \A i \in 1..Len(c2h') :
            /\ hostSeenSeq' < c2h'[i]
            /\ c2h'[i] <= clientSeq'
            /\ \A j \in 1..Len(c2h') : i < j => c2h'[i] < c2h'[j]
      <4> TAKE i \in 1..Len(c2h')
      <4>1. hostSeenSeq' < c2h'[i] /\ c2h'[i] <= clientSeq'
        BY <1>4, <2>0, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, HostProcessInterrupt
      <4>2. \A j \in 1..Len(c2h') : i < j => c2h'[i] < c2h'[j]
        <5> TAKE j \in 1..Len(c2h')
        <5> QED BY <1>4, <2>0, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, HostProcessInterrupt
      <4>3. QED
        BY <4>1, <4>2
    <3>3. \A i \in 1..Len(h2c') :
            /\ (h2c'[i].kind = "ack" => h2c'[i].seq <= hostSeenSeq')
            /\ (h2c'[i].kind = "audio" => h2c'[i].turn <= hostTurn')
      <4> TAKE i \in 1..Len(h2c')
      <4>1. CASE i <= Len(h2c)
        <5>1. (h2c[i].kind = "ack" => h2c[i].seq \in 1..MaxSeq) /\ (h2c[i].kind = "audio" => h2c[i].turn \in 0..MaxSeq)
          BY <1>4, <2>2, <4>1, ConstantsOK, H2CElemTypes DEF Inv, TypeOK
        <5>2. QED
          BY <1>4, <2>2, <3>1, <4>1, <5>1, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, HostProcessInterrupt
      <4>2. CASE i = Len(h2c) + 1
        BY <1>4, <2>0, <2>2, <4>2, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, HostProcessInterrupt
      <4>3. QED
        BY <2>2, <4>1, <4>2, SMT
    <3>4. \A i, j \in 1..Len(h2c') :
            (i < j /\ h2c'[i].kind = "ack" /\ h2c'[j].kind = "audio") => h2c'[i].seq <= h2c'[j].turn
      <4> TAKE i \in 1..Len(h2c'), j \in 1..Len(h2c')
      <4>1. CASE j <= Len(h2c)
        BY <1>4, <2>2, <4>1, SMT DEF Inv, SeqOrderOK, HostProcessInterrupt
      <4>2. CASE j = Len(h2c) + 1
        BY <1>4, <2>2, <4>2, SMT DEF Inv, SeqOrderOK, HostProcessInterrupt
      <4>3. QED
        BY <2>2, <4>1, <4>2, SMT
    <3>5. QED
      BY <1>4, <3>1, <3>2, <3>3, <3>4, SMT DEF Inv, SeqOrderOK, HostProcessInterrupt
  <2>5. GateClearsOnlyAfterStaleDrained'
    BY <1>4, <2>0, ConstantsOK, EmptySeq, SMT DEF Inv, TypeOK, GateClearsOnlyAfterStaleDrained, HostProcessInterrupt
  <2>6. NoStalePlayback'
    BY <1>4, SMT DEF Inv, NoStalePlayback, HostProcessInterrupt
  <2>7. QED
    BY <2>3, <2>4, <2>5, <2>6 DEF Inv
<1>5. CASE HostEndSuppressedTurn
  BY <1>5, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, GateClearsOnlyAfterStaleDrained, NoStalePlayback, HostEndSuppressedTurn
<1>6. CASE ClientDropGatedAudio
  <2>1. /\ Len(h2c) \in Nat
        /\ h2c' \in Seq(H2CMsg)
        /\ Head(h2c) = h2c[1]
        /\ Len(h2c') = Len(h2c) - 1
        /\ \A i \in 1..Len(h2c') : h2c'[i] = h2c[i + 1]
    BY <1>6, LenH2C, TailH2C DEF Inv, TypeOK, ClientDropGatedAudio
  <2>2. TypeOK'
    BY <1>6, <2>1, SMT DEF Inv, TypeOK, ClientDropGatedAudio
  <2>3. SeqOrderOK'
    <3>1. \A i \in 1..Len(h2c') :
            /\ (h2c'[i].kind = "ack" => h2c'[i].seq <= hostSeenSeq')
            /\ (h2c'[i].kind = "audio" => h2c'[i].turn <= hostTurn')
      <4> TAKE i \in 1..Len(h2c')
      <4> QED BY <1>6, <2>1, SMT DEF Inv, SeqOrderOK, ClientDropGatedAudio
    <3>2. \A i, j \in 1..Len(h2c') :
            (i < j /\ h2c'[i].kind = "ack" /\ h2c'[j].kind = "audio") => h2c'[i].seq <= h2c'[j].turn
      <4> TAKE i \in 1..Len(h2c'), j \in 1..Len(h2c')
      <4> QED BY <1>6, <2>1, SMT DEF Inv, SeqOrderOK, ClientDropGatedAudio
    <3>3. QED
      BY <1>6, <3>1, <3>2, SMT DEF Inv, SeqOrderOK, ClientDropGatedAudio
  <2>4. GateClearsOnlyAfterStaleDrained'
    BY <1>6, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, ClientDropGatedAudio
  <2>5. NoStalePlayback'
    BY <1>6, SMT DEF Inv, NoStalePlayback, ClientDropGatedAudio
  <2>6. QED
    BY <2>2, <2>3, <2>4, <2>5 DEF Inv
<1>7. CASE ClientPlayAudio
  <2>1. /\ Len(h2c) \in Nat
        /\ h2c' \in Seq(H2CMsg)
        /\ Head(h2c) = h2c[1]
        /\ Head(h2c) \in H2CMsg
        /\ Len(h2c') = Len(h2c) - 1
        /\ \A i \in 1..Len(h2c') : h2c'[i] = h2c[i + 1]
    BY <1>7, LenH2C, TailH2C DEF Inv, TypeOK, ClientPlayAudio
  <2>2. Head(h2c).turn \in 0..MaxSeq
    BY <1>7, <2>1, SMT DEF ClientPlayAudio, H2CMsg
  <2>3. TypeOK'
    BY <1>7, <2>1, <2>2, SMT DEF Inv, TypeOK, ClientPlayAudio
  <2>4. SeqOrderOK'
    <3>1. \A i \in 1..Len(h2c') :
            /\ (h2c'[i].kind = "ack" => h2c'[i].seq <= hostSeenSeq')
            /\ (h2c'[i].kind = "audio" => h2c'[i].turn <= hostTurn')
      <4> TAKE i \in 1..Len(h2c')
      <4> QED BY <1>7, <2>1, SMT DEF Inv, SeqOrderOK, ClientPlayAudio
    <3>2. \A i, j \in 1..Len(h2c') :
            (i < j /\ h2c'[i].kind = "ack" /\ h2c'[j].kind = "audio") => h2c'[i].seq <= h2c'[j].turn
      <4> TAKE i \in 1..Len(h2c'), j \in 1..Len(h2c')
      <4> QED BY <1>7, <2>1, SMT DEF Inv, SeqOrderOK, ClientPlayAudio
    <3>3. QED
      BY <1>7, <3>1, <3>2, SMT DEF Inv, SeqOrderOK, ClientPlayAudio
  <2>5. GateClearsOnlyAfterStaleDrained'
    <3> SUFFICES ASSUME awaitingSeq' = 0
                 PROVE /\ hostSeenSeq' = clientSeq'
                       /\ c2h' = <<>>
                       /\ \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
      BY DEF GateClearsOnlyAfterStaleDrained
    <3>1. \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
      <4> TAKE i \in 1..Len(h2c')
      <4> QED BY <1>7, <2>1, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, ClientPlayAudio
    <3>2. QED
      BY <1>7, <3>1, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, ClientPlayAudio
  <2>6. NoStalePlayback'
    BY <1>7, <2>1, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, NoStalePlayback, ClientPlayAudio
  <2>7. QED
    BY <2>3, <2>4, <2>5, <2>6 DEF Inv
<1>8. CASE ClientRecvAck
  <2>0. /\ Len(c2h) \in Nat /\ (Len(c2h) = 0 <=> c2h = <<>>)
    BY <1>8, ConstantsOK, LenC2H DEF Inv, TypeOK
  <2>1. /\ Len(h2c) \in Nat
        /\ h2c' \in Seq(H2CMsg)
        /\ Head(h2c) = h2c[1]
        /\ Head(h2c) \in H2CMsg
        /\ Len(h2c') = Len(h2c) - 1
        /\ \A i \in 1..Len(h2c') : h2c'[i] = h2c[i + 1]
    BY <1>8, LenH2C, TailH2C DEF Inv, TypeOK, ClientRecvAck
  <2>2. Head(h2c).seq \in 1..MaxSeq
    BY <1>8, <2>1, SMT DEF ClientRecvAck, H2CMsg
  <2>3. TypeOK'
    BY <1>8, <2>1, <2>2, ConstantsOK, SMT DEF Inv, TypeOK, ClientRecvAck
  <2>4. SeqOrderOK'
    <3>1. \A i \in 1..Len(h2c') :
            /\ (h2c'[i].kind = "ack" => h2c'[i].seq <= hostSeenSeq')
            /\ (h2c'[i].kind = "audio" => h2c'[i].turn <= hostTurn')
      <4> TAKE i \in 1..Len(h2c')
      <4> QED BY <1>8, <2>1, SMT DEF Inv, SeqOrderOK, ClientRecvAck
    <3>2. \A i, j \in 1..Len(h2c') :
            (i < j /\ h2c'[i].kind = "ack" /\ h2c'[j].kind = "audio") => h2c'[i].seq <= h2c'[j].turn
      <4> TAKE i \in 1..Len(h2c'), j \in 1..Len(h2c')
      <4> QED BY <1>8, <2>1, SMT DEF Inv, SeqOrderOK, ClientRecvAck
    <3>3. QED
      BY <1>8, <3>1, <3>2, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, ClientRecvAck
  <2>5. GateClearsOnlyAfterStaleDrained'
    <3> SUFFICES ASSUME awaitingSeq' = 0
                 PROVE /\ hostSeenSeq' = clientSeq'
                       /\ c2h' = <<>>
                       /\ \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
      BY DEF GateClearsOnlyAfterStaleDrained
    <3>1. CASE awaitingSeq = 0
      <4>1. \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
        <5> TAKE i \in 1..Len(h2c')
        <5> QED BY <1>8, <2>1, <3>1, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, ClientRecvAck
      <4>2. QED
        BY <1>8, <3>1, <4>1, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, ClientRecvAck
    <3>2. CASE awaitingSeq > 0
      <4>1. awaitingSeq = clientSeq /\ Head(h2c).seq >= clientSeq /\ Head(h2c).seq <= hostSeenSeq /\ hostSeenSeq = clientSeq
        BY <1>8, <2>1, <2>2, <3>2, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, ClientRecvAck
      <4>2. c2h = <<>>
        BY <1>8, <2>0, <4>1, ConstantsOK, SMT DEF Inv, TypeOK, SeqOrderOK, ClientRecvAck
      <4>3. \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
        <5> TAKE i \in 1..Len(h2c')
        <5>1. 1 \in 1..Len(h2c) /\ (i + 1) \in 1..Len(h2c) /\ 1 < i + 1 /\ h2c[1].kind = "ack" /\ h2c'[i] = h2c[i + 1]
          BY <1>8, <2>1, SMT DEF ClientRecvAck
        <5>2. h2c[i + 1].kind = "audio" => h2c[1].seq <= h2c[i + 1].turn
          BY <5>1, SMT DEF Inv, SeqOrderOK
        <5>2a. h2c[i + 1].kind = "audio" => h2c[i + 1].turn \in 0..MaxSeq
          BY <1>8, <5>1, ConstantsOK, H2CElemTypes DEF Inv, TypeOK
        <5>3. QED
          BY <1>8, <2>1, <2>2, <4>1, <5>1, <5>2, <5>2a, ConstantsOK, SMT DEF Inv, TypeOK, ClientRecvAck
      <4>4. QED
        BY <1>8, <4>1, <4>2, <4>3, SMT DEF ClientRecvAck
    <3>3. QED
      BY <3>1, <3>2, ConstantsOK, SMT DEF Inv, TypeOK
  <2>6. NoStalePlayback'
    BY <1>8, SMT DEF Inv, NoStalePlayback, ClientRecvAck
  <2>7. QED
    BY <2>3, <2>4, <2>5, <2>6 DEF Inv
<1>9. CASE ClientRecvProviderInterrupt
  <2>1. /\ Len(h2c) \in Nat
        /\ h2c' \in Seq(H2CMsg)
        /\ Head(h2c) = h2c[1]
        /\ Len(h2c') = Len(h2c) - 1
        /\ \A i \in 1..Len(h2c') : h2c'[i] = h2c[i + 1]
    BY <1>9, LenH2C, TailH2C DEF Inv, TypeOK, ClientRecvProviderInterrupt
  <2>2. TypeOK'
    BY <1>9, <2>1, SMT DEF Inv, TypeOK, ClientRecvProviderInterrupt
  <2>3. SeqOrderOK'
    <3>1. \A i \in 1..Len(h2c') :
            /\ (h2c'[i].kind = "ack" => h2c'[i].seq <= hostSeenSeq')
            /\ (h2c'[i].kind = "audio" => h2c'[i].turn <= hostTurn')
      <4> TAKE i \in 1..Len(h2c')
      <4> QED BY <1>9, <2>1, SMT DEF Inv, SeqOrderOK, ClientRecvProviderInterrupt
    <3>2. \A i, j \in 1..Len(h2c') :
            (i < j /\ h2c'[i].kind = "ack" /\ h2c'[j].kind = "audio") => h2c'[i].seq <= h2c'[j].turn
      <4> TAKE i \in 1..Len(h2c'), j \in 1..Len(h2c')
      <4> QED BY <1>9, <2>1, SMT DEF Inv, SeqOrderOK, ClientRecvProviderInterrupt
    <3>3. QED
      BY <1>9, <3>1, <3>2, SMT DEF Inv, SeqOrderOK, ClientRecvProviderInterrupt
  <2>4. GateClearsOnlyAfterStaleDrained'
    <3> SUFFICES ASSUME awaitingSeq' = 0
                 PROVE /\ hostSeenSeq' = clientSeq'
                       /\ c2h' = <<>>
                       /\ \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
      BY DEF GateClearsOnlyAfterStaleDrained
    <3>1. \A i \in 1..Len(h2c') : h2c'[i].kind = "audio" => h2c'[i].turn >= clientSeq'
      <4> TAKE i \in 1..Len(h2c')
      <4> QED BY <1>9, <2>1, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, ClientRecvProviderInterrupt
    <3>2. QED
      BY <1>9, <3>1, SMT DEF Inv, GateClearsOnlyAfterStaleDrained, ClientRecvProviderInterrupt
  <2>5. NoStalePlayback'
    BY <1>9, SMT DEF Inv, NoStalePlayback, ClientRecvProviderInterrupt
  <2>6. QED
    BY <2>2, <2>3, <2>4, <2>5 DEF Inv
<1>10. CASE UNCHANGED vars
  BY <1>10 DEF Inv, TypeOK, SeqOrderOK, GateClearsOnlyAfterStaleDrained, NoStalePlayback, vars
<1>11. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec
====
