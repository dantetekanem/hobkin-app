---- MODULE QuestionSlot ----
\* models: host/src/questions.ts, host/src/host.ts
\* words: A chat question has a host deadline, even when the window never responds.
EXTENDS Naturals, TLAPS

\* This projection uses two distinct accepted request ids and ends at the host's
\* close call; Questions.close itself is not an admission latch. Refusals that
\* leave the slot unchanged stutter, and validation is abstracted by Answer.
\* words: Occupant, ask kind, next bounded id, reply outcomes, and whether the projection ended.
VARIABLES slot, kind, nextId, replies, closed
\* words: The tuple left unchanged by stuttering.
vars == <<slot, kind, nextId, replies, closed>>

\* words: No question is pending and neither modeled request id has been used.
Init == /\ slot = 0 /\ kind = "none" /\ nextId = 1
        /\ replies = [i \in 1..2 |-> "unused"] /\ closed = FALSE
\* words: Each field has one of the bounded values represented here.
TypeOK == /\ slot \in 0..2 /\ nextId \in 1..3 /\ kind \in {"none", "quiet", "waiting", "chat"}
          /\ replies \in [1..2 -> {"unused", "pending", "answered", "deferred", "expired", "unavailable"}]
          /\ closed \in BOOLEAN

\* code: host/src/questions.ts:195
\* words: An accepted quiet or waiting question becomes the sole pending ask.
Ask(k) == /\ ~closed /\ slot = 0 /\ nextId <= 2 /\ k \in {"quiet", "waiting", "chat"}
          /\ slot' = nextId /\ kind' = k /\ nextId' = nextId + 1
          /\ replies' = [replies EXCEPT ![nextId] = "pending"] /\ UNCHANGED closed
\* code: host/src/questions.ts:156
\* words: A waiting ask displaces a quiet ask as deferred and is itself accepted.
ReplaceQuiet == /\ ~closed /\ kind = "quiet" /\ slot # 0 /\ nextId <= 2
                /\ replies' = [replies EXCEPT ![slot] = "deferred", ![nextId] = "pending"]
                /\ slot' = nextId /\ kind' \in {"waiting", "chat"} /\ nextId' = nextId + 1 /\ UNCHANGED closed
\* code: host/src/questions.ts:215
\* words: A valid answer resolves the occupant and clears the slot.
Answer == /\ slot # 0 /\ replies' = [replies EXCEPT ![slot] = "answered"]
          /\ slot' = 0 /\ kind' = "none" /\ UNCHANGED <<nextId, closed>>
\* code: host/src/questions.ts:193
\* words: Expired records the host timer's deferred result separately from manual Later; neither is an answer.
ExpireChat == /\ slot # 0 /\ kind = "chat"
              /\ replies' = [replies EXCEPT ![slot] = "expired"]
              /\ slot' = 0 /\ kind' = "none" /\ UNCHANGED <<nextId, closed>>
\* code: host/src/questions.ts:192
\* words: Abort, defer, or a non-chat timeout releases the slot without an answer.
Leave == /\ slot # 0 /\ replies' = [replies EXCEPT ![slot] = "deferred"]
         /\ slot' = 0 /\ kind' = "none" /\ UNCHANGED <<nextId, closed>>
\* code: host/src/host.ts:3711
\* words: Host close resolves any occupant as unavailable, not deferred, and ends this projection.
Close == /\ ~closed /\ closed' = TRUE /\ slot' = 0 /\ kind' = "none"
         /\ replies' = (IF slot # 0 THEN [replies EXCEPT ![slot] = "unavailable"] ELSE replies)
         /\ UNCHANGED nextId
\* words: One event from the question slot lifecycle may advance the state.
Next == (\E k \in {"quiet", "waiting", "chat"} : Ask(k)) \/ ReplaceQuiet \/ Answer \/ ExpireChat \/ Leave \/ Close
\* words: A running host eventually services a continuously pending timer. No window action is assumed.
Spec == Init /\ [][Next]_vars /\ WF_vars(ExpireChat)
\* words: A pending Companion ask cannot keep its slot forever.
ChatReleased == \A i \in 1..2 : (slot = i /\ kind = "chat") ~> (slot # i)

\* words: Only the occupant of the slot has a pending reply.
SlotMatchesPending == \A i \in 1..2 : (replies[i] = "pending") <=> (slot = i)
\* words: At host close there is no remaining occupant.
NoPendingOnClose == closed => slot = 0
\* words: A nonempty slot holds an id older than the next allocation.
AllocatedSlot == slot < nextId
\* words: The three safety rules together with the allocation fact used to prove preservation.
Inv == TypeOK /\ SlotMatchesPending /\ NoPendingOnClose /\ AllocatedSlot

\* words: Starting with no question establishes the invariant.
THEOREM InitiallySafe == Init => Inv
BY SMT DEF Init, Inv, TypeOK, SlotMatchesPending, NoPendingOnClose, AllocatedSlot

\* words: Every modeled event and every stuttering step preserves the invariant.
THEOREM Preserved == Inv /\ [Next]_vars => Inv'
<1>1. ASSUME Inv, NEW k \in {"quiet", "waiting", "chat"}, Ask(k) PROVE Inv'
  BY <1>1, SMT DEF Inv, TypeOK, SlotMatchesPending, NoPendingOnClose, AllocatedSlot, Ask
<1>2. Inv /\ ReplaceQuiet => Inv'
  BY SMT DEF Inv, TypeOK, SlotMatchesPending, NoPendingOnClose, AllocatedSlot, ReplaceQuiet
<1>3. Inv /\ Answer => Inv'
  BY SMT DEF Inv, TypeOK, SlotMatchesPending, NoPendingOnClose, AllocatedSlot, Answer
<1>4. Inv /\ Leave => Inv'
  BY SMT DEF Inv, TypeOK, SlotMatchesPending, NoPendingOnClose, AllocatedSlot, Leave
<1>5. Inv /\ Close => Inv'
  BY SMT DEF Inv, TypeOK, SlotMatchesPending, NoPendingOnClose, AllocatedSlot, Close
<1>6. Inv /\ UNCHANGED vars => Inv'
  BY SMT DEF vars, Inv, TypeOK, SlotMatchesPending, NoPendingOnClose, AllocatedSlot
<1>7. Inv /\ ExpireChat => Inv'
  BY SMT DEF Inv, TypeOK, SlotMatchesPending, NoPendingOnClose, AllocatedSlot, ExpireChat
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7 DEF Next

\* words: The invariant holds throughout every behavior of this bounded model.
THEOREM AlwaysSafe == Spec => []Inv
BY PTL, InitiallySafe, Preserved DEF Spec
====
