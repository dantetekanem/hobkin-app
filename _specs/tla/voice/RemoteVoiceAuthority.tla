---- MODULE RemoteVoiceAuthority ----
\* models: _specs/096-remote-voice-bridge/spec.md (pre-implementation design)
\* words: Exclusive, device-bound voice authority and single-use signed approval, fenced at admission and effect commit.
EXTENDS Naturals, TLAPS
CONSTANTS Devices, Local, None, MaxGeneration, MaxNonce
ASSUME ConstantsOK == /\ Local # None /\ Local \notin Devices /\ None \notin Devices
                      /\ MaxGeneration \in Nat /\ MaxNonce \in Nat

\* Integers abstract fresh UUIDs/nonces without reuse. A binding is
\* <<device, session, epoch, leaseId>>. Crypto is abstracted by verified
\* boolean inputs; a TRUE input means verification over the supplied exact
\* tuple under the pinned key and the protocol domain, not a client claim.
\* Expire models crossing the 60s TTL, and TargetChange models a change to
\* the frozen target revision/scope; either fences admission AND commit.
\* For incoming post-handshake control, frame="valid" abstracts authenticated
\* 0x02, a fresh envelope sequence and exact-next ctrl_seq. Media gaps may
\* advance the authenticated envelope sequence, but never the control stream.
\* Byte/sequence arithmetic itself is separately checked by wire fixtures.
VARIABLES trust, enabled, online, lease, scopes, handle, challenge, receipt
vars == <<trust, enabled, online, lease, scopes, handle, challenge, receipt>>
Base == {"voice", "chat", "agents_read"}
Caps == Base \cup {"approvals"}
\* Different immutable digests stand for exact eligible Action Item answers,
\* main-chat prompts or scoped-agent starts. A delegated effect must carry
\* the same digest and principal; no unrestricted main-chat seat is Tier 1.
Digests == {"actionA", "actionB"}
ControlFrames == {"valid", "badTag", "wrongKind", "wrongCtrlSeq"}
ValidControl(frame) == frame = "valid"
TrustStates == {"new", "base", "approved", "revoked"}
Bindings == (Devices \cup {Local, None}) \X Nat \X Nat \X Nat
Empty == <<None, 0, 0, 0>>
Phases == {"none", "pending", "admitted", "denied", "spent", "invalid"}
Open == {"pending", "admitted"}
Kinds == {"none", "pairRejected", "busy", "restart", "stale", "reload",
          "tier1", "tier2", "delegate2", "deniedTier1", "spoken",
          "deniedDirect3", "deniedDelegate3", "deniedSignature", "deniedApproval",
          "localBroadcast", "remoteBroadcast", "peerUpdate", "offlineRejected",
          "mailboxRejected", "tier3", "woke", "disconnected", "controlRejected"}
NoReceipt == <<"none", Empty, "none", 0>>
Grants(t) == IF t = "approved" THEN Caps ELSE IF t = "base" THEN Base ELSE {}
IsRemote == lease[1] \in Devices
Live(p) == /\ IsRemote /\ enabled /\ online /\ p = lease
           /\ trust[lease[1]] \in {"base", "approved"}
Allows(p, cap) == Live(p) /\ cap \in scopes /\ cap \in Grants(trust[p[1]])
ClearLease == <<None, lease[2], 0, lease[4]>>
NewLease(d) == <<d, lease[4] + 1, 1, lease[4] + 1>>
\* challenge = <<phase, exact binding, immutable digest, nonce>>. The nonce
\* also abstracts the unique challenge ID. Inactive slots keep only the
\* monotone nonce, not usable authority; prior signed replies remain inputs.
CloseChallenge(status) == <<status, Empty, "none", challenge[4]>>
FenceChallenge == IF challenge[1] \in Open THEN CloseChallenge("invalid") ELSE challenge
Fence == /\ handle' = Empty /\ challenge' = FenceChallenge
ClearVoice == /\ lease' = ClearLease /\ scopes' = {} /\ Fence
TypeOK == /\ trust \in [Devices -> TrustStates] /\ enabled \in BOOLEAN /\ online \in BOOLEAN
          /\ lease \in Bindings /\ scopes \subseteq Caps /\ handle \in Bindings
          /\ challenge \in Phases \X Bindings \X (Digests \cup {"none"}) \X Nat
          /\ receipt \in Kinds \X Bindings \X (Caps \cup Digests \cup {"none"}) \X Nat
Init == /\ trust = [d \in Devices |-> "new"] /\ enabled = TRUE /\ online = TRUE
        /\ lease = Empty /\ scopes = {} /\ handle = Empty
        /\ challenge = <<"none", Empty, "none", 0>> /\ receipt = NoReceipt

\* code: _specs/096-remote-voice-bridge/spec.md:18
\* words: A SAS-verified, owner-approved exact key/grant association; approval opt-in is independent.
Pair(d, optIn, verified) ==
  /\ enabled /\ trust[d] = "new" /\ verified
  /\ trust' = [trust EXCEPT ![d] = IF optIn THEN "approved" ELSE "base"]
  /\ receipt' = NoReceipt
  /\ UNCHANGED <<enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:18
RejectPair(d, verified) ==
  /\ trust[d] = "new" /\ ~verified
  /\ receipt' = <<"pairRejected", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:21
\* words: Verified hello can claim only an empty lease, with scopes restricted to the exact pinned grants.
AcquireRemote(d, granted, verified) ==
  /\ enabled /\ online /\ verified /\ lease[1] = None
  /\ "voice" \in granted /\ granted \subseteq Grants(trust[d])
  /\ lease' = NewLease(d) /\ scopes' = granted /\ Fence
  /\ receipt' = NoReceipt
  /\ UNCHANGED <<trust, enabled, online>>

\* code: _specs/096-remote-voice-bridge/spec.md:24
AcquireLocal ==
  /\ lease[1] = None /\ lease' = NewLease(Local) /\ scopes' = {} /\ Fence
  /\ receipt' = NoReceipt
  /\ UNCHANGED <<trust, enabled, online>>

\* code: _specs/096-remote-voice-bridge/spec.md:24
Busy(d) ==
  /\ lease[1] # None /\ d # lease[1]
  /\ receipt' = <<"busy", lease, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:24
Takeover ==
  /\ IsRemote /\ lease' = NewLease(Local) /\ scopes' = {} /\ Fence
  /\ receipt' = NoReceipt
  /\ UNCHANGED <<trust, enabled, online>>

\* code: _specs/096-remote-voice-bridge/spec.md:24
Release(p) ==
  /\ lease[1] # None /\ p = lease /\ ClearVoice
  /\ receipt' = NoReceipt /\ UNCHANGED <<trust, enabled, online>>

\* code: _specs/096-remote-voice-bridge/spec.md:21
Rekey(p, verified) ==
  /\ Live(p) /\ verified
  /\ lease' = <<lease[1], lease[2], lease[3] + 1, lease[4] + 1>> /\ Fence
  /\ receipt' = NoReceipt /\ UNCHANGED <<trust, enabled, online, scopes>>

\* code: _specs/096-remote-voice-bridge/spec.md:31
Disconnect ==
  /\ IsRemote /\ ClearVoice
  /\ receipt' = <<"disconnected", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online>>

\* code: _specs/096-remote-voice-bridge/spec.md:31
Offline ==
  /\ online /\ online' = FALSE /\ ClearVoice
  /\ receipt' = NoReceipt /\ UNCHANGED <<trust, enabled>>

\* code: _specs/096-remote-voice-bridge/spec.md:31
Wake ==
  /\ ~online /\ online' = TRUE /\ receipt' = <<"woke", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:31
Restart ==
  /\ ClearVoice /\ receipt' = <<"restart", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online>>

\* code: _specs/096-remote-voice-bridge/spec.md:19
Revoke(d) ==
  /\ trust[d] \in {"base", "approved"}
  /\ trust' = [trust EXCEPT ![d] = "revoked"]
  /\ IF lease[1] = d THEN ClearVoice ELSE UNCHANGED <<lease, scopes, handle, challenge>>
  /\ receipt' = NoReceipt /\ UNCHANGED <<enabled, online>>

\* code: _specs/096-remote-voice-bridge/spec.md:19
Kill ==
  /\ enabled /\ enabled' = FALSE /\ trust' = [d \in Devices |-> "revoked"]
  /\ IF IsRemote THEN ClearVoice ELSE UNCHANGED <<lease, scopes, handle, challenge>>
  /\ receipt' = NoReceipt /\ UNCHANGED online

\* code: _specs/096-remote-voice-bridge/spec.md:24
CaptureHandle ==
  /\ lease[1] # None /\ handle' = lease /\ receipt' = NoReceipt
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:24
UseHandle(p) ==
  /\ lease[1] # None /\ p = handle /\ p = lease
  /\ receipt' = <<"reload", p, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:24
StaleHandle(p) ==
  /\ (p # lease \/ lease[1] = None \/ p # handle)
  /\ receipt' = <<"stale", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:27
Tier1(p, cap, frame) ==
  /\ ValidControl(frame) /\ Allows(p, cap) /\ cap \in Base
  /\ receipt' = <<"tier1", p, cap, 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:27
RejectTier1(p, cap) ==
  /\ cap \in Base /\ ~Allows(p, cap)
  /\ receipt' = <<"deniedTier1", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:28
Issue(p, digest, frame) ==
  /\ ValidControl(frame) /\ Allows(p, "approvals") /\ digest \in Digests /\ challenge[1] \notin Open
  /\ challenge' = <<"pending", p, digest, challenge[4] + 1>>
  /\ receipt' = NoReceipt /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle>>

\* Bound to the stored challenge, including lease/epoch (retained host state)
\* and nonce/ID, device identity, session and digest (signed wire payload).
Matches(p, digest, nonce) ==
  /\ Allows(p, "approvals") /\ p = challenge[2]
  /\ digest = challenge[3] /\ nonce = challenge[4]
CanRespond(p, digest, nonce, verified) ==
  /\ verified /\ challenge[1] = "pending" /\ Matches(p, digest, nonce)

\* code: _specs/096-remote-voice-bridge/spec.md:28
\* words: Atomic compare-and-consume before any awaited work.
Admit(p, digest, nonce, verified, frame) ==
  /\ ValidControl(frame) /\ CanRespond(p, digest, nonce, verified)
  /\ challenge' = <<"admitted", p, digest, nonce>>
  /\ receipt' = NoReceipt /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle>>

\* code: _specs/096-remote-voice-bridge/spec.md:28
Deny(p, digest, nonce, verified, frame) ==
  /\ ValidControl(frame) /\ CanRespond(p, digest, nonce, verified) /\ challenge' = CloseChallenge("denied")
  /\ receipt' = NoReceipt /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle>>

\* code: _specs/096-remote-voice-bridge/spec.md:28
RejectApproval(p, digest, nonce, verified) ==
  /\ verified /\ ~CanRespond(p, digest, nonce, verified)
  /\ receipt' = <<"deniedApproval", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:28
RejectSignature ==
  /\ challenge[1] = "pending"
  /\ ~CanRespond(challenge[2], challenge[3], challenge[4], FALSE)
  /\ receipt' = <<"deniedSignature", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:27
Spoken ==
  /\ IsRemote /\ receipt' = <<"spoken", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:28
ExpireChallenge ==
  /\ challenge[1] \in Open /\ challenge' = CloseChallenge("invalid")
  /\ receipt' = NoReceipt /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle>>

\* code: _specs/096-remote-voice-bridge/spec.md:27
TargetChange ==
  /\ challenge[1] \in Open /\ challenge' = CloseChallenge("invalid")
  /\ receipt' = <<"stale", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle>>

\* code: _specs/096-remote-voice-bridge/spec.md:28
\* words: Recheck exact frozen intent and authority at the actual side-effect boundary, direct or delegated.
Commit(p, digest, nonce, delegated) ==
  /\ challenge[1] = "admitted" /\ Matches(p, digest, nonce)
  /\ challenge' = CloseChallenge("spent")
  /\ receipt' = <<IF delegated THEN "delegate2" ELSE "tier2", p, digest, nonce>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle>>

\* code: _specs/096-remote-voice-bridge/spec.md:27
RejectTier3(delegated) ==
  /\ IsRemote
  /\ receipt' = <<IF delegated THEN "deniedDelegate3" ELSE "deniedDirect3", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:20
HostBroadcast ==
  /\ receipt' = <<"localBroadcast", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:25
PeerUpdate(p) ==
  /\ Allows(p, "agents_read") /\ receipt' = <<"peerUpdate", p, "agents_read", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:31
OfflineRequest(p) ==
  /\ p[1] \in Devices /\ ~Live(p)
  /\ receipt' = <<"offlineRejected", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:31
MailboxRequest ==
  /\ receipt' = <<"mailboxRejected", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* code: _specs/096-remote-voice-bridge/spec.md:22
RejectControl(frame) ==
  /\ ~ValidControl(frame)
  /\ receipt' = <<"controlRejected", Empty, "none", 0>>
  /\ UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>

\* Sample authentic/stale/foreign bindings including each individual field
\* mismatch. Separate field variations avoid a redundant Cartesian product.
\* Request predicates below are proved for ALL bindings, not only samples.
Inputs == {lease, Empty}
  \cup {<<d, lease[2], lease[3], lease[4]>> : d \in Devices \cup {Local}}
  \cup {<<lease[1], s, lease[3], lease[4]>> : s \in 0..lease[2]}
  \cup {<<lease[1], lease[2], e, lease[4]>> : e \in 0..lease[3]}
  \cup {<<lease[1], lease[2], lease[3], g>> : g \in 0..lease[4]}
Nonces == 0..challenge[4]
\* Negotiation samples the full grant and dropping any one capability.
ScopeChoices(d) == {Grants(trust[d])} \cup {Grants(trust[d]) \ {c} : c \in Caps}
Next ==
  \/ \E d \in Devices, opt \in BOOLEAN, v \in BOOLEAN : Pair(d, opt, v)
  \/ \E d \in Devices, v \in BOOLEAN : RejectPair(d, v)
  \/ \E d \in Devices : \E g \in ScopeChoices(d), v \in BOOLEAN : AcquireRemote(d, g, v)
  \/ AcquireLocal
  \/ \E d \in Devices \cup {Local} : Busy(d)
  \/ Takeover
  \/ \E p \in Inputs : Release(p)
  \/ \E p \in Inputs, v \in BOOLEAN : Rekey(p, v)
  \/ Disconnect \/ Offline \/ Wake \/ Restart
  \/ \E d \in Devices : Revoke(d)
  \/ Kill \/ CaptureHandle
  \/ \E p \in Inputs : UseHandle(p)
  \/ \E p \in Inputs : StaleHandle(p)
  \/ \E p \in Inputs, c \in Base, f \in ControlFrames : Tier1(p, c, f)
  \/ \E p \in Inputs, c \in Base : RejectTier1(p, c)
  \/ \E p \in Inputs, d \in Digests, f \in ControlFrames : Issue(p, d, f)
  \/ \E p \in Inputs, d \in Digests, n \in Nonces, v \in BOOLEAN, f \in ControlFrames : Admit(p, d, n, v, f)
  \/ \E p \in Inputs, d \in Digests, n \in Nonces, v \in BOOLEAN, f \in ControlFrames : Deny(p, d, n, v, f)
  \/ \E p \in Inputs, d \in Digests, n \in Nonces, v \in BOOLEAN : RejectApproval(p, d, n, v)
  \/ RejectSignature \/ Spoken \/ ExpireChallenge \/ TargetChange
  \/ \E p \in Inputs, d \in Digests, n \in Nonces, delegated \in BOOLEAN : Commit(p, d, n, delegated)
  \/ \E delegated \in BOOLEAN : RejectTier3(delegated)
  \/ HostBroadcast
  \/ \E p \in Inputs : PeerUpdate(p)
  \/ \E p \in Inputs : OfflineRequest(p)
  \/ MailboxRequest
  \/ \E f \in ControlFrames : RejectControl(f)
Spec == Init /\ [][Next]_vars

\* TLC bounds fresh identity histories, not authority checks or real limits.
SmallHistory == lease[4] <= MaxGeneration /\ challenge[4] <= MaxNonce
ExclusiveLease == /\ lease[2] <= lease[4]
                  /\ IF lease[1] = None THEN lease[3] = 0 ELSE lease[3] > 0
                  /\ IF IsRemote THEN Live(lease) /\ "voice" \in scopes
                         /\ scopes \subseteq Grants(trust[lease[1]]) ELSE scopes = {}
HandleBound == handle = Empty \/ (lease[1] # None /\ handle = lease)
ChallengeBound ==
  IF challenge[1] \in Open THEN
    /\ Matches(challenge[2], challenge[3], challenge[4])
    /\ challenge[3] \in Digests /\ challenge[4] > 0
  ELSE /\ challenge[2] = Empty /\ challenge[3] = "none"
NoRemoteTier3OrBroadcast == receipt[1] \notin {"tier3", "remoteBroadcast"}
Inv == TypeOK /\ ExclusiveLease /\ HandleBound /\ ChallengeBound /\ NoRemoteTier3OrBroadcast

\* Transition invariants distinguish the actual effect at dispatch from an
\* attempted request. A receipt is observation only; it grants no authority.
\* An unchanged receipt is not a new observed effect; Tier 2 commits always
\* change the challenge phase in the very same transition.
ReceiptAuthority ==
  /\ receipt' # receipt =>
    /\ (receipt'[1] \in {"tier1", "peerUpdate"} =>
         Allows(receipt'[2], receipt'[3]) /\ receipt'[3] \in Base)
    /\ (receipt'[1] \in {"tier2", "delegate2"} =>
         challenge[1] = "admitted" /\ Matches(receipt'[2], receipt'[3], receipt'[4])
         /\ challenge'[1] = "spent")
    /\ (receipt'[1] = "reload" => lease[1] # None /\ receipt'[2] = lease /\ receipt'[2] = handle)
LeaseContinuity ==
  /\ lease'[4] >= lease[4]
  /\ lease' # lease /\ lease'[1] # None => lease'[4] > lease[4]
  /\ lease[1] # None /\ lease'[1] # None /\ lease[1] # lease'[1] => lease'[1] = Local
SingleUse ==
  /\ challenge'[4] >= challenge[4]
  /\ challenge'[1] = "pending" /\ challenge'[4] = challenge[4] => challenge[1] = "pending"
  /\ challenge'[1] = "admitted" => challenge[1] \in {"pending", "admitted"}
  /\ challenge'[1] = "spent" /\ challenge'[4] = challenge[4] => challenge[1] \in {"admitted", "spent"}
DurableRevoke == /\ (~enabled => ~enabled')
                 /\ \A d \in Devices : trust[d] = "revoked" => trust'[d] = "revoked"
FencedOnLoss == lease' # lease => challenge'[1] \notin Open /\ handle' = Empty
SafeEffects == [][ReceiptAuthority]_vars
NoHijack == [][LeaseContinuity]_vars
NoReplay == [][SingleUse]_vars
NoTrustResurrection == [][DurableRevoke]_vars
FenceLoss == [][FencedOnLoss]_vars

LEMMA InitHolds == Init => Inv
  BY ConstantsOK, SMT DEF Init, Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches

LEMMA StepKeeps == Inv /\ [Next]_vars =>
  Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE
  Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  OBVIOUS
<1>1. ASSUME NEW d \in Devices, NEW opt \in BOOLEAN, NEW v \in BOOLEAN, Pair(d, opt, v)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>1, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Pair
<1>2. ASSUME NEW d \in Devices, NEW v \in BOOLEAN, RejectPair(d, v)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>2, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, RejectPair
<1>3. ASSUME NEW d \in Devices, NEW g, NEW v \in BOOLEAN, AcquireRemote(d, g, v)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>3, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, AcquireRemote, NewLease, Fence, FenceChallenge, CloseChallenge
<1>4. CASE AcquireLocal
  BY <1>4, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, AcquireLocal, NewLease, Fence, FenceChallenge, CloseChallenge
<1>5. ASSUME NEW d, Busy(d)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>5, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Busy
<1>6. CASE Takeover
  BY <1>6, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Takeover, NewLease, Fence, FenceChallenge, CloseChallenge
<1>7. ASSUME NEW p, Release(p)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>7, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Release, ClearVoice, ClearLease, Fence, FenceChallenge, CloseChallenge
<1>8. ASSUME NEW p, NEW v \in BOOLEAN, Rekey(p, v)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>8, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Rekey, Fence, FenceChallenge, CloseChallenge
<1>9. CASE Disconnect
  BY <1>9, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Disconnect, ClearVoice, ClearLease, Fence, FenceChallenge, CloseChallenge
<1>10. CASE Offline
  BY <1>10, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Offline, ClearVoice, ClearLease, Fence, FenceChallenge, CloseChallenge
<1>11. CASE Wake
  BY <1>11, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Wake
<1>12. CASE Restart
  BY <1>12, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Restart, ClearVoice, ClearLease, Fence, FenceChallenge, CloseChallenge
<1>13. ASSUME NEW d \in Devices, Revoke(d)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>13, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Revoke, ClearVoice, ClearLease, Fence, FenceChallenge, CloseChallenge
<1>14. CASE Kill
  BY <1>14, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Kill, ClearVoice, ClearLease, Fence, FenceChallenge, CloseChallenge
<1>15. CASE CaptureHandle
  <2>1. Inv'
    BY <1>15, ConstantsOK, SMTT(15) DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, CaptureHandle
  <2>2. ReceiptAuthority
    BY <1>15, SMTT(15) DEF ReceiptAuthority, Allows, Live, IsRemote, Grants, Matches, Base, NoReceipt, Empty, CaptureHandle
  <2>3. LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
    BY <1>15, ConstantsOK, SMTT(15) DEF Inv, TypeOK, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, CaptureHandle
  <2>4. QED
    BY <2>1, <2>2, <2>3
<1>16. ASSUME NEW p, UseHandle(p)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>16, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, UseHandle
<1>17. ASSUME NEW p, StaleHandle(p)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>17, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, StaleHandle
<1>18. ASSUME NEW p, NEW c, NEW f, Tier1(p, c, f)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>18, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Tier1, ValidControl
<1>19. ASSUME NEW p, NEW c, RejectTier1(p, c)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>19, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, RejectTier1
<1>20. ASSUME NEW p, NEW d, NEW f, Issue(p, d, f)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>20, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Issue, ValidControl
<1>21. ASSUME NEW p, NEW d, NEW n, NEW v \in BOOLEAN, NEW f, Admit(p, d, n, v, f)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>21, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Admit, CanRespond, ValidControl
<1>22. ASSUME NEW p, NEW d, NEW n, NEW v \in BOOLEAN, NEW f, Deny(p, d, n, v, f)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>22, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Deny, CanRespond, CloseChallenge, ValidControl
<1>23. ASSUME NEW p, NEW d, NEW n, NEW v \in BOOLEAN, RejectApproval(p, d, n, v)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  BY <1>23, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, RejectApproval, CanRespond
<1>24. CASE RejectSignature
  BY <1>24, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, RejectSignature, CanRespond
<1>25. CASE Spoken
  BY <1>25, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Spoken
<1>26. CASE ExpireChallenge
  BY <1>26, ConstantsOK, SMT DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, ReceiptAuthority, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, ExpireChallenge, CloseChallenge
<1>27. CASE TargetChange
  <2>1. Inv'
    BY <1>27, ConstantsOK, SMTT(15) DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, TargetChange, CloseChallenge
  <2>2. ReceiptAuthority
    BY <1>27, SMTT(15) DEF ReceiptAuthority, Allows, Live, IsRemote, Grants, Matches, Base, NoReceipt, Empty, TargetChange, CloseChallenge
  <2>3. LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
    BY <1>27, ConstantsOK, SMTT(15) DEF Inv, TypeOK, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, TargetChange, CloseChallenge
  <2>4. QED
    BY <2>1, <2>2, <2>3
<1>28. ASSUME NEW p, NEW d, NEW n, NEW delegated \in BOOLEAN, Commit(p, d, n, delegated)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  <2>1. Inv'
    BY <1>28, ConstantsOK, SMTT(15) DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, Commit, CloseChallenge
  <2>2. ReceiptAuthority
    BY <1>28, SMTT(15) DEF ReceiptAuthority, Allows, Live, IsRemote, Grants, Matches, Base, NoReceipt, Empty, Commit, CloseChallenge
  <2>3. LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
    BY <1>28, ConstantsOK, SMTT(15) DEF Inv, TypeOK, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, Commit, CloseChallenge
  <2>4. QED
    BY <2>1, <2>2, <2>3
<1>29. ASSUME NEW delegated \in BOOLEAN, RejectTier3(delegated)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  <2>1. Inv'
    BY <1>29, ConstantsOK, SMTT(15) DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, RejectTier3
  <2>2. ReceiptAuthority
    BY <1>29, SMTT(15) DEF ReceiptAuthority, Allows, Live, IsRemote, Grants, Matches, Base, NoReceipt, Empty, RejectTier3
  <2>3. LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
    BY <1>29, ConstantsOK, SMTT(15) DEF Inv, TypeOK, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, RejectTier3
  <2>4. QED
    BY <2>1, <2>2, <2>3
<1>30. CASE HostBroadcast
  <2>1. Inv'
    <3>1. UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>
      BY <1>30 DEF HostBroadcast
    <3>2. receipt' \in Kinds \X Bindings \X (Caps \cup Digests \cup {"none"}) \X Nat
      BY <1>30, ConstantsOK, SMTT(15) DEF HostBroadcast, Inv, TypeOK, Kinds, Bindings, Caps, Base, Digests, Empty, Allows, Live, IsRemote, Grants
    <3>3. TypeOK'
      BY <3>1, <3>2 DEF Inv, TypeOK
    <3>4. ExclusiveLease' /\ HandleBound' /\ ChallengeBound'
      BY <3>1 DEF Inv, ExclusiveLease, HandleBound, ChallengeBound, IsRemote, Live, Allows, Grants, Matches
    <3>5. NoRemoteTier3OrBroadcast'
      BY <1>30 DEF HostBroadcast, NoRemoteTier3OrBroadcast
    <3>6. QED
      BY <3>3, <3>4, <3>5 DEF Inv
  <2>2. ReceiptAuthority
    BY <1>30, SMTT(15) DEF ReceiptAuthority, Allows, Live, IsRemote, Grants, Matches, Base, NoReceipt, Empty, HostBroadcast
  <2>3. LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
    BY <1>30, ConstantsOK, SMTT(15) DEF Inv, TypeOK, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, HostBroadcast
  <2>4. QED
    BY <2>1, <2>2, <2>3
<1>31. ASSUME NEW p, PeerUpdate(p)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  <2>1. Inv'
    <3>1. UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>
      BY <1>31 DEF PeerUpdate
    <3>2. receipt' \in Kinds \X Bindings \X (Caps \cup Digests \cup {"none"}) \X Nat
      BY <1>31, ConstantsOK, SMTT(15) DEF PeerUpdate, Inv, TypeOK, Kinds, Bindings, Caps, Base, Digests, Empty, Allows, Live, IsRemote, Grants
    <3>3. TypeOK'
      BY <3>1, <3>2 DEF Inv, TypeOK
    <3>4. ExclusiveLease' /\ HandleBound' /\ ChallengeBound'
      BY <3>1 DEF Inv, ExclusiveLease, HandleBound, ChallengeBound, IsRemote, Live, Allows, Grants, Matches
    <3>5. NoRemoteTier3OrBroadcast'
      BY <1>31 DEF PeerUpdate, NoRemoteTier3OrBroadcast
    <3>6. QED
      BY <3>3, <3>4, <3>5 DEF Inv
  <2>2. ReceiptAuthority
    BY <1>31, SMTT(15) DEF ReceiptAuthority, Allows, Live, IsRemote, Grants, Matches, Base, NoReceipt, Empty, PeerUpdate
  <2>3. LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
    BY <1>31, ConstantsOK, SMTT(15) DEF Inv, TypeOK, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, PeerUpdate
  <2>4. QED
    BY <2>1, <2>2, <2>3
<1>32. ASSUME NEW p, OfflineRequest(p)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  <2>1. Inv'
    <3>1. UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>
      BY <1>32 DEF OfflineRequest
    <3>2. receipt' \in Kinds \X Bindings \X (Caps \cup Digests \cup {"none"}) \X Nat
      BY <1>32, ConstantsOK, SMTT(15) DEF OfflineRequest, Inv, TypeOK, Kinds, Bindings, Caps, Base, Digests, Empty, Allows, Live, IsRemote, Grants
    <3>3. TypeOK'
      BY <3>1, <3>2 DEF Inv, TypeOK
    <3>4. ExclusiveLease' /\ HandleBound' /\ ChallengeBound'
      BY <3>1 DEF Inv, ExclusiveLease, HandleBound, ChallengeBound, IsRemote, Live, Allows, Grants, Matches
    <3>5. NoRemoteTier3OrBroadcast'
      BY <1>32 DEF OfflineRequest, NoRemoteTier3OrBroadcast
    <3>6. QED
      BY <3>3, <3>4, <3>5 DEF Inv
  <2>2. ReceiptAuthority
    BY <1>32, SMTT(15) DEF ReceiptAuthority, Allows, Live, IsRemote, Grants, Matches, Base, NoReceipt, Empty, OfflineRequest
  <2>3. LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
    BY <1>32, ConstantsOK, SMTT(15) DEF Inv, TypeOK, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, OfflineRequest
  <2>4. QED
    BY <2>1, <2>2, <2>3
<1>33. CASE MailboxRequest
  <2>1. Inv'
    <3>1. UNCHANGED <<trust, enabled, online, lease, scopes, handle, challenge>>
      BY <1>33 DEF MailboxRequest
    <3>2. receipt' \in Kinds \X Bindings \X (Caps \cup Digests \cup {"none"}) \X Nat
      BY <1>33, ConstantsOK, SMTT(15) DEF MailboxRequest, Inv, TypeOK, Kinds, Bindings, Caps, Base, Digests, Empty, Allows, Live, IsRemote, Grants
    <3>3. TypeOK'
      BY <3>1, <3>2 DEF Inv, TypeOK
    <3>4. ExclusiveLease' /\ HandleBound' /\ ChallengeBound'
      BY <3>1 DEF Inv, ExclusiveLease, HandleBound, ChallengeBound, IsRemote, Live, Allows, Grants, Matches
    <3>5. NoRemoteTier3OrBroadcast'
      BY <1>33 DEF MailboxRequest, NoRemoteTier3OrBroadcast
    <3>6. QED
      BY <3>3, <3>4, <3>5 DEF Inv
  <2>2. ReceiptAuthority
    BY <1>33, SMTT(15) DEF ReceiptAuthority, Allows, Live, IsRemote, Grants, Matches, Base, NoReceipt, Empty, MailboxRequest
  <2>3. LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
    BY <1>33, ConstantsOK, SMTT(15) DEF Inv, TypeOK, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, MailboxRequest
  <2>4. QED
    BY <2>1, <2>2, <2>3
<1>34. ASSUME NEW f, RejectControl(f)
      PROVE Inv' /\ ReceiptAuthority /\ LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
  <2>1. Inv'
    BY <1>34, ConstantsOK, SMTT(15) DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, RejectControl
  <2>2. ReceiptAuthority
    BY <1>34, SMTT(15) DEF ReceiptAuthority, Allows, Live, IsRemote, Grants, Matches, Base, NoReceipt, Empty, RejectControl
  <2>3. LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
    BY <1>34, ConstantsOK, SMTT(15) DEF Inv, TypeOK, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, RejectControl
  <2>4. QED
    BY <2>1, <2>2, <2>3
<1>35. CASE UNCHANGED vars
  <2>1. Inv'
    BY <1>35, ConstantsOK, SMTT(15) DEF Inv, TypeOK, ExclusiveLease, HandleBound, ChallengeBound, NoRemoteTier3OrBroadcast, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, NoReceipt, Grants, IsRemote, Live, Allows, Matches, vars
  <2>2. ReceiptAuthority
    BY <1>35, SMTT(15) DEF ReceiptAuthority, Allows, Live, IsRemote, Grants, Matches, Base, NoReceipt, Empty, vars
  <2>3. LeaseContinuity /\ SingleUse /\ DurableRevoke /\ FencedOnLoss
    BY <1>35, ConstantsOK, SMTT(15) DEF Inv, TypeOK, Base, Caps, Digests, TrustStates, Bindings, Phases, Open, Kinds, Empty, LeaseContinuity, SingleUse, DurableRevoke, FencedOnLoss, vars
  <2>4. QED
    BY <2>1, <2>2, <2>3
<1>36. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19, <1>20, <1>21, <1>22, <1>23, <1>24, <1>25, <1>26, <1>27, <1>28, <1>29, <1>30, <1>31, <1>32, <1>33, <1>34, <1>35 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec

THEOREM AlwaysAuthority == Spec =>
  SafeEffects /\ NoHijack /\ NoReplay /\ NoTrustResurrection /\ FenceLoss
<1>1. Inv /\ [Next]_vars => [ReceiptAuthority]_vars /\ [LeaseContinuity]_vars /\
                   [SingleUse]_vars /\ [DurableRevoke]_vars /\ [FencedOnLoss]_vars
  BY StepKeeps
<1>2. QED
  BY AlwaysInv, <1>1, PTL DEF Spec, SafeEffects, NoHijack, NoReplay, NoTrustResurrection, FenceLoss
====
