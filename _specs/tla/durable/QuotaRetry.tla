---- MODULE QuotaRetry ----
\* words: A quota failure authorizes at most one automatic continuation of the same failed context.
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/quota-resume.mjs
\* models: packages/hobkin/src/cli/hobkins.mjs

\* One main/durable conversation. Others have disjoint tickets. chain identifies the
\* user-initiated lineage, sent identifies its current turn, route abstracts the
\* session/engine/model identity. Bounds on clock and chains are for TLC only.
\* Clock ticks also abstract scheduler wakeups; no fairness or dispatch guarantee
\* is assumed. Provider classification and atomic storage/dispatch fences are
\* interfaces to the model, not proofs about harnesses, filesystems or network IO.
CONSTANTS Horizon, MaxChain
ASSUME Bounds == /\ Horizon \in Nat /\ Horizon > 0 /\ MaxChain \in Nat
VARIABLES chain, sent, spent, route, phase, target, resetAt, now, process, gate, request
vars == <<chain, sent, spent, route, phase, target, resetAt, now, process, gate, request>>

Budget == 3
Kinds == {"manual", "active", "queued", "scheduler", "approval"}
Free == gate \in {"open", "cleared"}
Online == process # "offline"
Context == <<chain, sent, route>>
ProviderPending == phase \in {"provider", "provider-retry"}
TicketLive == phase \in {"armed", "claimed"}
Captured == phase = "settled" \/ TicketLive
Due == resetAt <= now
Resume == <<"resume", target>>
Phases == {"provider", "provider-retry", "settled", "armed", "claimed",
           "unknown", "unsafe", "exhausted", "abandoned", "stopped", "switched", "complete"}

Init == /\ chain = 0 /\ sent = 0 /\ spent = 0 /\ route = 0
        /\ phase = "provider" /\ target = <<0, 0, 0>> /\ resetAt = 0 /\ now = 0
        /\ process = "awake" /\ gate = "open" /\ request = "none"

ProviderRetry == /\ Online /\ phase = "provider"
                 /\ phase' = "provider-retry"
                 /\ UNCHANGED <<chain, sent, spent, route, target, resetAt, now, process, gate, request>>

\* Callback parameters may describe a stale turn or route. Only a matching newly
\* terminal quota outcome with a trusted absolute reset can become a candidate.
\* Separate settlement and arming overapproximates the failed-turn commit:
\* invalidation can also win between receipt of the result and that commit.
\* code: packages/hobkin/src/cli/quota-resume.mjs:30
Settle(ended, deadline) == /\ Online /\ ProviderPending /\ ended = Context
                           /\ spent < Budget /\ deadline \in Nat /\ deadline > 0 /\ deadline <= Horizon
                           /\ phase' = "settled" /\ target' = ended /\ resetAt' = deadline
                           /\ UNCHANGED <<chain, sent, spent, route, now, process, gate, request>>

\* code: packages/hobkin/src/cli/quota-resume.mjs:54
ManualOnly(reason) == /\ Online /\ ProviderPending /\ spent < Budget
                      /\ reason \in {"unknown", "unsafe"} /\ phase' = reason
                      /\ UNCHANGED <<chain, sent, spent, route, target, resetAt, now, process, gate, request>>

\* code: packages/hobkin/src/cli/quota-resume.mjs:56
Exhaust == /\ Online /\ ProviderPending /\ spent = Budget /\ phase' = "exhausted"
           /\ UNCHANGED <<chain, sent, spent, route, target, resetAt, now, process, gate, request>>

\* code: packages/hobkin/src/cli/quota-resume.mjs:54
Arm == /\ Online /\ phase = "settled" /\ target = Context /\ spent < Budget
       /\ phase' = "armed"
       /\ UNCHANGED <<chain, sent, spent, route, target, resetAt, now, process, gate, request>>

\* The epoch advances by wall time, not by time spent awake (including while offline).
Tick == /\ now < Horizon /\ now' = now + 1
        /\ UNCHANGED <<chain, sent, spent, route, phase, target, resetAt, process, gate, request>>

\* A nonempty gate represents any one of the conflicting sources. Multiple
\* obstacles are equivalent to a nonempty gate until the last clears.
Block(owner) == /\ Free /\ owner \in Kinds /\ gate' = owner
                /\ UNCHANGED <<chain, sent, spent, route, phase, target, resetAt, now, process, request>>

\* "cleared" is semantically open, but distinguishes the coverage of returning there.
Unblock == /\ ~Free /\ gate' = "cleared"
           /\ UNCHANGED <<chain, sent, spent, route, phase, target, resetAt, now, process, request>>

\* Atomic consume-before-send. The armed record is no longer claimable, and
\* its ordinal is spent durably even if this process never sends the request.
\* code: packages/hobkin/src/cli/quota-resume.mjs:94
Claim == /\ Online /\ phase = "armed" /\ target = Context /\ Due /\ Free /\ spent < Budget
         /\ phase' = "claimed" /\ spent' = spent + 1
         /\ UNCHANGED <<chain, sent, route, target, resetAt, now, process, gate, request>>

\* Dispatch consumes the process-local permit. The only automatic request
\* carries the saved context and the resume verb, never a replayed input.
\* code: packages/hobkin/src/cli/hobkins.mjs:1049
Dispatch == /\ Online /\ phase = "claimed" /\ target = Context /\ Due /\ Free
            /\ phase' = "provider" /\ sent' = sent + 1 /\ request' = Resume
            /\ UNCHANGED <<chain, spent, route, target, resetAt, now, process, gate>>

\* A conflict at final validation drops the consumed permit, not a pending ticket.
\* code: packages/hobkin/src/cli/hobkins.mjs:1050
RejectClaim == /\ phase = "claimed" /\ ~Free /\ phase' = "abandoned"
               /\ UNCHANGED <<chain, sent, spent, route, target, resetAt, now, process, gate, request>>

\* An unclaimed ticket survives suspension/relaunch with its absolute deadline.
\* On process loss an uncertain claim is abandoned, not dispatched or rearmed.
Suspend == /\ Online /\ process' = "offline"
           /\ phase' = IF phase = "claimed" THEN "abandoned" ELSE phase
           /\ UNCHANGED <<chain, sent, spent, route, target, resetAt, now, gate, request>>

\* As with "cleared", "relaunched" is an awake value retained for coverage.
Relaunch == /\ ~Online /\ process' = "relaunched"
            /\ UNCHANGED <<chain, sent, spent, route, phase, target, resetAt, now, gate, request>>

\* code: packages/hobkin/src/cli/quota-resume.mjs:63
Invalidate(end) == /\ phase # end /\ phase' = end
                   /\ route' = IF end = "switched" THEN 1 - route ELSE route
                   /\ UNCHANGED <<chain, sent, spent, target, resetAt, now, process, gate, request>>

\* A newer user-initiated turn starts a new chain and never inherits a permit.
NewTurn == /\ Online /\ chain < MaxChain
           /\ chain' = chain + 1 /\ sent' = 0 /\ spent' = 0 /\ phase' = "provider"
           /\ request' = "none" /\ UNCHANGED <<route, target, resetAt, now, process, gate>>

Next == \/ ProviderRetry
        \/ \E c \in 0..MaxChain, n \in 0..Budget, r \in 0..1, d \in 1..Horizon : Settle(<<c,n,r>>, d)
        \/ \E reason \in {"unknown", "unsafe"} : ManualOnly(reason)
        \/ Exhaust
        \/ Arm \/ Tick \/ \E owner \in Kinds : Block(owner)
        \/ Unblock \/ Claim \/ Dispatch \/ RejectClaim \/ Suspend \/ Relaunch
        \/ \E end \in {"stopped", "switched", "complete"} : Invalidate(end)
        \/ NewTurn

Spec == Init /\ [][Next]_vars

TypeOK == /\ chain \in Nat /\ chain <= MaxChain /\ route \in {0, 1} /\ phase \in Phases
          /\ now \in Nat /\ now <= Horizon /\ resetAt \in Nat /\ resetAt <= Horizon
          /\ process \in {"awake", "offline", "relaunched"} /\ gate \in Kinds \cup {"open", "cleared"}

\* The monotone consumed ordinal and the number of sends can only differ by
\* an unsent claim. Only the owner of that live permit can spend it on a send.
Ledger == /\ sent \in Nat /\ spent \in Nat /\ sent <= spent /\ spent <= Budget
          /\ (phase = "claimed" => spent = sent + 1)
          /\ (ProviderPending \/ phase \in {"settled", "armed"} => spent = sent)
TicketSafety == /\ (Captured => target = Context /\ resetAt > 0)
                /\ (phase = "claimed" => Online /\ Due)
Inv == TypeOK /\ Ledger /\ TicketSafety

\* Action properties check the emitted request and the preconditions at the
\* actual side-effect boundary, not just when the deadline was armed.
SingleSend == /\ chain' >= chain
              /\ (chain' = chain => spent' >= spent /\ sent' >= sent)
              /\ (chain' = chain /\ sent' # sent =>
                    /\ phase = "claimed" /\ spent = sent + 1
                    /\ sent' = spent /\ spent' = spent /\ phase' # "claimed")
DispatchSafety == chain' = chain /\ sent' # sent =>
                     /\ Online /\ Free /\ Due /\ target = Context
                     /\ request' = <<"resume", Context>>
ClaimSafety == chain' = chain /\ spent' # spent =>
                  /\ phase = "armed" /\ Online /\ Free /\ Due /\ target = Context
                  /\ spent' = spent + 1 /\ phase' = "claimed" /\ sent' = sent
TicketLifecycle ==
    /\ (phase' = "settled" /\ phase # "settled" =>
          /\ ProviderPending /\ Online /\ spent < Budget /\ resetAt' > 0 /\ target' = Context)
    /\ (phase' = "armed" /\ phase # "armed" => phase = "settled" /\ target = Context)
    /\ (chain' # chain \/ route' # route => ~Captured')
    /\ (phase = "armed" /\ chain' = chain /\ route' = route =>
          phase' \in {"armed", "claimed", "stopped", "complete"})
Durability == /\ (Captured /\ Captured' => target' = target /\ resetAt' = resetAt)
              /\ (phase = "claimed" /\ ~Online' => phase' = "abandoned" /\ spent' = spent /\ sent' = sent)
AtMostOnce == [][SingleSend]_vars
SafeDispatch == [][DispatchSafety /\ ClaimSafety]_vars
DurableRetry == [][TicketLifecycle /\ Durability]_vars

LEMMA Initial == Init => Inv
  BY Bounds, SMT DEF Init, Inv, TypeOK, Phases, Ledger, TicketSafety, Budget,
                     ProviderPending, Captured, TicketLive

StepGoal == Inv' /\ SingleSend /\ DispatchSafety /\ ClaimSafety /\ TicketLifecycle /\ Durability

LEMMA Preserve == Inv /\ [Next]_vars => StepGoal
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE StepGoal
  OBVIOUS
<1> USE DEF StepGoal, Inv, TypeOK, Ledger, TicketSafety, SingleSend, DispatchSafety, ClaimSafety,
            Phases, Captured, TicketLive, Context, ProviderPending, Budget, Due, Online, Free,
            TicketLifecycle, Durability
<1>a. CASE ProviderRetry
  BY <1>a, SMT DEF ProviderRetry
<1>b. ASSUME NEW c \in 0..MaxChain, NEW n \in 0..Budget, NEW r \in 0..1,
              NEW d \in 1..Horizon, Settle(<<c,n,r>>, d) PROVE StepGoal
  BY <1>b, SMT DEF Settle
<1>c. ASSUME NEW reason \in {"unknown", "unsafe"}, ManualOnly(reason) PROVE StepGoal
  BY <1>c, SMT DEF ManualOnly
<1>x. CASE Exhaust
  BY <1>x, SMT DEF Exhaust
<1>d. CASE Arm
  BY <1>d, SMT DEF Arm
<1>e. CASE Tick
  BY <1>e, Bounds, SMT DEF Tick
<1>f. ASSUME NEW owner \in Kinds, Block(owner) PROVE StepGoal
  BY <1>f, SMT DEF Block
<1>g. CASE Unblock
  BY <1>g, SMT DEF Unblock
<1>h. CASE Claim
  BY <1>h, SMT DEF Claim
<1>i. CASE Dispatch
  BY <1>i, SMT DEF Dispatch, Resume
<1>y. CASE RejectClaim
  BY <1>y, SMT DEF RejectClaim
<1>j. CASE Suspend
  BY <1>j, SMT DEF Suspend
<1>k. CASE Relaunch
  BY <1>k, SMT DEF Relaunch
<1>l. ASSUME NEW end \in {"stopped", "switched", "complete"}, Invalidate(end) PROVE StepGoal
  BY <1>l, SMT DEF Invalidate
<1>m. CASE NewTurn
  BY <1>m, Bounds, SMT DEF NewTurn
<1>n. CASE UNCHANGED vars
  BY <1>n, SMT DEF vars
<1> QED
  BY <1>a, <1>b, <1>c, <1>x, <1>d, <1>e, <1>f, <1>g, <1>h, <1>i, <1>y, <1>j, <1>k, <1>l, <1>m, <1>n DEF Next

THEOREM BoundedAndValid == Spec => []Inv
<1>1. Inv /\ [Next]_vars => Inv'
  BY Preserve DEF StepGoal
<1> QED
  BY Initial, <1>1, PTL DEF Spec

THEOREM AtMostOnceAndSafe == Spec => AtMostOnce /\ SafeDispatch
<1>1. Inv /\ [Next]_vars => [SingleSend]_vars /\ [DispatchSafety /\ ClaimSafety]_vars
  BY Preserve DEF StepGoal
<1> QED
  BY BoundedAndValid, <1>1, PTL DEF Spec, AtMostOnce, SafeDispatch

THEOREM PersistOrFailClosed == Spec => DurableRetry
<1>1. Inv /\ [Next]_vars => [TicketLifecycle /\ Durability]_vars
  BY Preserve DEF StepGoal
<1> QED
  BY BoundedAndValid, <1>1, PTL DEF Spec, DurableRetry
====
