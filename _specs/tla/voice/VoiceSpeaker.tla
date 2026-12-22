---- MODULE VoiceSpeaker ----
\* models: ui/src/features/voice/speaker.ts, ui/src/features/voice/audio.ts, ui/src/features/voice/store.ts
\* words: Each duplex graph routes its post-gain output through one speaker across bursts. This checks ownership and readiness, not audible sound.
EXTENDS TLAPS

\* The two output edges are independent. attached means a retained element with
\* srcObject; live is its destination track, not the microphone. settled means
\* no outstanding speaker readiness promise, including when closed.
VARIABLES phase, media, direct, attached, live, settled, burst, retired
speaker == <<phase, media, direct, attached, live, settled>>
vars == <<speaker, burst, retired>>

TypeOK ==
  /\ phase \in {"closed", "raw", "mic", "pending", "playing", "direct"}
  /\ media \in BOOLEAN /\ direct \in BOOLEAN /\ attached \in BOOLEAN
  /\ live \in BOOLEAN /\ settled \in BOOLEAN
  /\ burst \in {"fresh", "active", "idle", "flushed", "acked"}
  /\ retired \in {"none", "queued", "delivered"}

Init ==
  /\ phase = "closed" /\ media = FALSE /\ direct = FALSE
  /\ attached = FALSE /\ live = FALSE /\ settled = TRUE
  /\ burst = "fresh" /\ retired = "none"

\* code: ui/src/features/voice/audio.ts:815
\* words: A raw recording never builds the speaker chain.
CaptureOnly ==
  /\ phase = "closed" /\ phase' = "raw"
  /\ UNCHANGED <<media, direct, attached, live, settled, burst, retired>>

\* code: ui/src/features/voice/audio.ts:838
\* words: Initial start or context rebuild has acquired the duplex microphone.
MicAcquired ==
  /\ phase = "closed" /\ phase' = "mic"
  /\ UNCHANGED <<media, direct, attached, live, settled, burst, retired>>

\* code: ui/src/features/voice/speaker.ts:61
\* words: Mac with stream support: connect only the stream destination and call play.
StartMedia ==
  /\ phase = "mic" /\ phase' = "pending"
  /\ media' = TRUE /\ attached' = TRUE /\ live' = TRUE /\ settled' = FALSE
  /\ UNCHANGED <<direct, burst, retired>>

\* code: ui/src/features/voice/speaker.ts:15
\* words: Other environments and failed construction use the context destination.
StartDirect ==
  /\ phase = "mic" /\ phase' = "direct" /\ direct' = TRUE
  /\ UNCHANGED <<media, attached, live, settled, burst, retired>>

\* code: ui/src/features/voice/speaker.ts:38
\* words: Successful play settles startup, not the end of an individual PCM burst.
PlayResolved ==
  /\ phase = "pending" /\ phase' = "playing" /\ settled' = TRUE
  /\ UNCHANGED <<media, direct, attached, live, burst, retired>>

\* code: ui/src/features/voice/speaker.ts:42
ReleaseMedia == media' = FALSE /\ attached' = FALSE /\ live' = FALSE /\ settled' = TRUE

\* A throw is StartMedia immediately followed by FallBack. An already closed
\* context follows Close instead: fallback cannot reconnect that output.
\* code: ui/src/features/voice/speaker.ts:56
\* words: Throw, rejection or timeout at startup, or error/pause/ended at either stage. Retire before connecting direct in the same JS turn.
FallBack ==
  /\ phase \in {"pending", "playing"} /\ ReleaseMedia
  /\ phase' = "direct" /\ direct' = TRUE /\ retired' = "queued"
  /\ UNCHANGED burst

\* code: ui/src/features/voice/audio.ts:574
\* words: Stop or teardown before replacement releases both edges, even during startup.
Close ==
  /\ phase # "closed" /\ phase' = "closed" /\ ReleaseMedia /\ direct' = FALSE
  /\ retired' = IF media THEN "queued" ELSE retired
  /\ burst' = "fresh"

\* One representative retired closure survives any number of graph changes.
\* Delivery records the otherwise invisible callback for coverage.
\* code: ui/src/features/voice/speaker.ts:53
\* words: An old failure sees its own detached speaker; a late success only settles an already settled promise.
LateCallback ==
  /\ retired = "queued" /\ retired' = "delivered"
  /\ UNCHANGED <<speaker, burst>>

\* code: ui/src/features/voice/audio.ts:975
\* words: Model session bursts after speaker readiness, not individual packet scheduling.
Burst ==
  /\ phase \in {"playing", "direct"} /\ burst \in {"fresh", "idle", "acked"}
  /\ burst' = "active" /\ UNCHANGED <<speaker, retired>>

\* code: ui/src/features/voice/audio.ts:978
Idle ==
  /\ burst = "active" /\ burst' = "idle" /\ UNCHANGED <<speaker, retired>>

\* code: ui/src/features/voice/audio.ts:1019
\* words: Interrupt flushes sources and swaps the upstream burst gain only.
Interrupt ==
  /\ burst = "active" /\ burst' = "flushed" /\ UNCHANGED <<speaker, retired>>

\* code: ui/src/features/voice/store.ts:809
Acknowledge ==
  /\ burst = "flushed" /\ burst' = "acked" /\ UNCHANGED <<speaker, retired>>

Next ==
  \/ CaptureOnly \/ MicAcquired \/ StartMedia \/ StartDirect \/ PlayResolved
  \/ FallBack \/ Close \/ LateCallback \/ Burst \/ Idle \/ Interrupt \/ Acknowledge

\* Only the startup deadline is assumed to run if still pending, not play itself.
\* code: ui/src/features/voice/speaker.ts:35
Deadline == phase = "pending" /\ FallBack
Spec == Init /\ [][Next]_vars /\ WF_vars(Deadline)

OneSpeaker ==
  /\ ~(media /\ direct)
  /\ media <=> phase \in {"pending", "playing"}
  /\ direct <=> phase = "direct"
  /\ attached = media /\ live = media
Ready ==
  /\ settled <=> phase # "pending"
  /\ burst # "fresh" => settled /\ (media \/ direct)
Inv == TypeOK /\ OneSpeaker /\ Ready

DirectStep == direct => direct' \/ phase' = "closed"
LateStep == (retired = "queued" /\ retired' = "delivered") => UNCHANGED <<speaker, burst>>
BurstStep == (burst' # burst /\ burst' # "fresh") => UNCHANGED speaker
DirectUntilClose == [][DirectStep]_vars
NoResurrection == [][LateStep]_vars
BurstsKeepSpeaker == [][BurstStep]_vars
StartupSettles == (phase = "pending") ~> settled

LEMMA Initially == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, OneSpeaker, Ready

LEMMA Inductive == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Inv, TypeOK, OneSpeaker, Ready, Next, vars, speaker, CaptureOnly,
     MicAcquired, StartMedia, StartDirect, PlayResolved, ReleaseMedia, FallBack,
     Close, LateCallback, Burst, Idle, Interrupt, Acknowledge

THEOREM AlwaysSafe == Spec => []Inv
  BY Initially, Inductive, PTL DEF Spec

LEMMA RoutingStep == Inv /\ [Next]_vars => DirectStep /\ LateStep /\ BurstStep
  BY SMT DEF Inv, OneSpeaker, DirectStep, LateStep, BurstStep, Next, vars,
     speaker, CaptureOnly, MicAcquired, StartMedia, StartDirect, PlayResolved,
     ReleaseMedia, FallBack, Close, LateCallback, Burst, Idle, Interrupt, Acknowledge

THEOREM RoutingHistory == Spec => DirectUntilClose /\ NoResurrection /\ BurstsKeepSpeaker
  BY AlwaysSafe, RoutingStep, PTL DEF Spec, DirectUntilClose, NoResurrection, BurstsKeepSpeaker
====
