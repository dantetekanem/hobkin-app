---- MODULE DurableMailReceipt ----
\* models: packages/hobkin/src/cli/hobkins.mjs, packages/hobkin/src/cli/runner.mjs, packages/hobkin/src/cli/runtime.mjs, packages/hobkin/src/cli/application.mjs
\* One ordinary local recipient, two mail items, and serialized delivery up to the first explicit End.
\* Crash recovery, failed injection, main-agent wakes, and reopening are outside this projection.
\* words: A waiting recipient admits the oldest message into its next turn atomically; a working recipient can accept steering before its durable receipt is removed.
EXTENDS Naturals, Sequences, FiniteSets
\* words: Separate pending mail, accepted steering, and retired receipts.
VARIABLES queue, next, accepted, phase, taken, dropped
\* words: Track the queue, next identifier, accepted steering, recipient phase, consumed receipts, and discarded receipts.
vars == <<queue, next, accepted, phase, taken, dropped>>

\* words: One waiting local recipient has no outstanding or historical mail.
Init == /\ queue = <<>> /\ next = 1 /\ accepted = {} /\ phase = "waiting" /\ taken = {} /\ dropped = {}

\* code: packages/hobkin/src/cli/hobkins.mjs:2025
\* words: Append a new local message with its next FIFO identifier.
Send == /\ next <= 2 /\ phase # "ended" /\ queue' = Append(queue, next) /\ next' = next + 1
        /\ UNCHANGED <<accepted, phase, taken, dropped>>

\* code: packages/hobkin/src/cli/hobkins.mjs:2071
\* words: Remove the oldest item as the waiting recipient enters its next turn.
Start == /\ phase = "waiting" /\ Len(queue) > 0 /\ accepted = {}
         /\ taken' = taken \cup {Head(queue)} /\ queue' = Tail(queue) /\ phase' = "working"
         /\ UNCHANGED <<next, accepted, dropped>>

\* code: packages/hobkin/src/cli/hobkins.mjs:2092
\* words: The working recipient's ready channel accepts the oldest outstanding message as steering.
Steer == /\ phase = "working" /\ Len(queue) > 0 /\ accepted = {}
         /\ accepted' = {Head(queue)} /\ UNCHANGED <<queue, next, phase, taken, dropped>>

\* code: packages/hobkin/src/cli/hobkins.mjs:2106
\* words: Acknowledge accepted steering by removing exactly its durable queue entry.
Ack == /\ Len(queue) > 0 /\ accepted = {Head(queue)} /\ accepted' = {} /\ queue' = Tail(queue)
       /\ taken' = taken \cup accepted /\ UNCHANGED <<next, phase, dropped>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1494
\* words: Completion returns the working recipient to waiting.
Finish == /\ phase = "working" /\ phase' = "waiting" /\ UNCHANGED <<queue, next, accepted, taken, dropped>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1704
\* words: Explicitly ending the recipient discards its outstanding queue entries.
End == /\ phase # "ended" /\ phase' = "ended" /\ dropped' = dropped \cup {queue[i] : i \in 1..Len(queue)}
       /\ queue' = <<>> /\ accepted' = {} /\ UNCHANGED <<next, taken>>

\* words: Send, admit a turn, steer, acknowledge, finish, or close this local recipient.
Next == Send \/ Start \/ Steer \/ Ack \/ Finish \/ End

\* words: Start with an empty mailbox and allow deliveries and lifecycle changes or no change.
Spec == Init /\ [][Next]_vars

\* words: Every sent message is still queued, was consumed, or had its receipt discarded on explicit end.
Accounted == (taken \cup dropped \cup {queue[i] : i \in 1..Len(queue)}) = 1..(next - 1)

\* words: Consumption never jumps over an older message.
Fifo == \A i \in taken : \A j \in 1..(i - 1) : j \in taken
====
