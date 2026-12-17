---- MODULE AcpMediaRecovery ----
\* models: host/src/antigravity/harness.ts
\* words: A durable chat whose native media context already failed. An explicit handoff can replace the native binding, never the local transcript. One admitted host turn and one native checkpoint are modeled. Provider internals and delivery of in-flight tool calls are outside the model.
EXTENDS TLAPS
VARIABLES phase, request, checkpoint, binding, carried, dispatch
vars == <<phase, request, checkpoint, binding, carried, dispatch>>

Phases == {"waiting", "opening", "ready", "rejected", "settled"}
Requests == {"ordinary", "recovery"}
Bindings == {"old", "clean"}
Texts == {"none", "new"}

TypeOK == /\ phase \in Phases /\ request \in Requests /\ checkpoint \in BOOLEAN
          /\ binding \in Bindings /\ carried \in Texts /\ dispatch \in {"none", "old", "clean"}
Init == /\ phase = "waiting" /\ request \in Requests /\ checkpoint = FALSE
        /\ binding = "old" /\ carried = "none" /\ dispatch = "none"

\* code: host/src/antigravity/harness.ts:992
\* words: The failure marker blocks another ordinary prompt on that same native checkpoint.
RefuseBlocked == /\ phase = "waiting" /\ request = "ordinary" /\ ~checkpoint
                 /\ phase' = "rejected"
                 /\ UNCHANGED <<request, checkpoint, binding, carried, dispatch>>

\* code: host/src/antigravity/harness.ts:992
\* words: A later confirmed native checkpoint releases the block; the old session ID alone does not.
ManualCheckpoint == /\ phase = "waiting" /\ ~checkpoint
                    /\ checkpoint' = TRUE
                    /\ UNCHANGED <<phase, request, binding, carried, dispatch>>

\* code: host/src/antigravity/harness.ts:1033
DispatchAfterCompact == /\ phase = "waiting" /\ request = "ordinary" /\ checkpoint
                        /\ phase' = "settled" /\ dispatch' = "old" /\ carried' = "new"
                        /\ UNCHANGED <<request, checkpoint, binding>>

\* code: host/src/antigravity/harness.ts:466
\* words: Recovery requires explicit new text from the user. It opens a fresh native session instead of resuming old media.
OpenClean == /\ phase = "waiting" /\ request = "recovery"
             /\ phase' = "opening"
             /\ UNCHANGED <<request, checkpoint, binding, carried, dispatch>>

\* code: host/src/antigravity/harness.ts:791
\* words: Open and configure succeeded with a distinct native ID, but the old binding is still authoritative until the prompt is sent.
ReadyClean == /\ phase = "opening"
              /\ phase' = "ready"
              /\ UNCHANGED <<request, checkpoint, binding, carried, dispatch>>

\* code: host/src/antigravity/harness.ts:1128
\* words: Opening failed or the turn stopped before dispatch. Preserve the old binding and send nothing.
RejectClean == /\ phase \in {"opening", "ready"}
               /\ phase' = "rejected"
               /\ UNCHANGED <<request, checkpoint, binding, carried, dispatch>>

\* code: host/src/antigravity/harness.ts:1032
\* words: Once the new text is submitted, keep the clean binding even if its result fails. There is no retry against either context.
DispatchHandoff == /\ phase = "ready"
                   /\ phase' = "settled" /\ dispatch' = "clean" /\ carried' = "new" /\ binding' = "clean"
                   /\ UNCHANGED <<request, checkpoint>>

Next == RefuseBlocked \/ ManualCheckpoint \/ DispatchAfterCompact \/ OpenClean \/ ReadyClean \/ RejectClean \/ DispatchHandoff
Spec == Init /\ [][Next]_vars

BeforeDispatch == phase # "settled" => (binding = "old" /\ dispatch = "none" /\ carried = "none")
AuthorizedClean == /\ (phase \in {"opening", "ready"} => request = "recovery")
                   /\ ((binding = "clean") <=> (dispatch = "clean"))
                   /\ (dispatch = "clean" => request = "recovery")
SafeOld == dispatch = "old" => (request = "ordinary" /\ checkpoint)
NeverReplay == phase = "settled" => (dispatch # "none" /\ carried = "new")
Inv == TypeOK /\ BeforeDispatch /\ AuthorizedClean /\ SafeOld /\ NeverReplay

LEMMA InitOK == Init => Inv
  BY DEF Init, Inv, TypeOK, Phases, Requests, Bindings, Texts, BeforeDispatch, AuthorizedClean, SafeOld, NeverReplay

LEMMA StepOK == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE DEF Inv, TypeOK, Phases, Requests, Bindings, Texts, BeforeDispatch, AuthorizedClean, SafeOld, NeverReplay
<1>1. CASE RefuseBlocked
  BY <1>1 DEF RefuseBlocked
<1>2. CASE ManualCheckpoint
  BY <1>2 DEF ManualCheckpoint
<1>3. CASE DispatchAfterCompact
  BY <1>3 DEF DispatchAfterCompact
<1>4. CASE OpenClean
  BY <1>4 DEF OpenClean
<1>5. CASE ReadyClean
  BY <1>5 DEF ReadyClean
<1>6. CASE RejectClean
  BY <1>6 DEF RejectClean
<1>7. CASE DispatchHandoff
  BY <1>7 DEF DispatchHandoff
<1>8. CASE UNCHANGED vars
  BY <1>8 DEF vars
<1>9. QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitOK, StepOK, PTL DEF Spec
====
